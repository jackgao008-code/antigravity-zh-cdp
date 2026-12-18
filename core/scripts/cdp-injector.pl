#!/usr/bin/perl
use strict;
use warnings;
use IO::Socket::INET;
use IO::Select;
use MIME::Base64 qw(encode_base64);
use JSON::PP qw(decode_json encode_json);
use Time::HiRes qw(sleep time);
use Encode qw(decode encode);
use File::Basename qw(dirname);
use File::Spec;

# Antigravity macOS 零依赖原生 CDP 注入器（仅使用 macOS 自带 Perl 5.34 核心模块）。
# 当用户本机未安装 Node.js 时自动由 launch-zh.command 调用。

$| = 1;

my $port = 19222;
my $once = 0;
my $wait_seconds = 30;

for (my $i = 0; $i < @ARGV; $i++) {
  if ($ARGV[$i] eq '--port' && defined $ARGV[$i + 1]) {
    $port = int($ARGV[++$i]) || 19222;
  } elsif ($ARGV[$i] eq '--wait' && defined $ARGV[$i + 1]) {
    $wait_seconds = int($ARGV[++$i]) || 30;
  } elsif ($ARGV[$i] eq '--once') {
    $once = 1;
  }
}

my $base_dir = dirname(File::Spec->rel2abs($0));
# 若脚本位于 scripts/ 子目录，则词库与 overlay.js 在上一级目录
my $root_dir = -f File::Spec->catfile($base_dir, 'overlay.js')
  ? $base_dir
  : dirname($base_dir);

sub read_raw_bytes {
  my ($path) = @_;
  open my $fh, '<:raw', $path or die "无法读取文件 $path: $!\n";
  local $/;
  my $data = <$fh>;
  close $fh;
  return $data;
}

my $overlay_src = decode('UTF-8', read_raw_bytes(File::Spec->catfile($root_dir, 'overlay.js')));
my $dict_json   = decode('UTF-8', read_raw_bytes(File::Spec->catfile($root_dir, 'dict.json')));

my $payload = "(function(){\n"
  . "  if (!window.electronNative || !window.nativeStorage) {\n"
  . "    return { status: 'skipped-non-hub' };\n"
  . "  }\n"
  . "  var __mod = { exports: {} };\n"
  . "  (function(module, exports){\n"
  . $overlay_src . "\n"
  . "  })(__mod, __mod.exports);\n"
  . "  if (__mod.exports && typeof __mod.exports.installInBrowser === 'function') {\n"
  . "    return __mod.exports.installInBrowser(" . $dict_json . ");\n"
  . "  }\n"
  . "  return { status: 'missing-installer' };\n"
  . "})();";

my $PREFLIGHT_EXPR = 'Boolean(typeof window !== "undefined" && window.electronNative && window.nativeStorage)';

sub http_get_json {
  my ($p, $req_path) = @_;
  my $sock = IO::Socket::INET->new(
    PeerAddr => '127.0.0.1',
    PeerPort => $p,
    Proto    => 'tcp',
    Timeout  => 1.5
  ) or return undef;

  binmode($sock);
  print $sock "GET $req_path HTTP/1.1\r\nHost: 127.0.0.1:$p\r\nConnection: close\r\n\r\n";

  my $raw = '';
  while (my $n = sysread($sock, my $buf, 16384)) {
    $raw .= $buf;
  }
  close $sock;

  my ($head, $body) = split(/\r\n\r\n/, $raw, 2);
  return undef unless defined $head && defined $body && $head =~ /^HTTP\/1\.[01]\s+200\b/i;
  if ($head =~ /Transfer-Encoding:\s*chunked/i) {
    my $decoded = '';
    while ($body =~ s/^([0-9a-fA-F]+)\r\n//) {
      my $chunk_len = hex($1);
      last if $chunk_len == 0;
      $decoded .= substr($body, 0, $chunk_len, '');
      substr($body, 0, 2, '');
    }
    $body = $decoded;
  }
  my $parsed = eval { decode_json($body) };
  return $parsed;
}

sub is_hub_target {
  my ($t, $cdp_port) = @_;
  return 0 unless ref($t) eq 'HASH';
  my $type = $t->{type} // '';
  return 0 unless $type eq 'page' || $type eq 'webview';

  my $url = $t->{url} // '';
  return 0 unless $url =~ m{^http://(127\.0\.0\.1|localhost):(\d+)(?:/|$)}i;

  my $ws = $t->{webSocketDebuggerUrl} // '';
  return 0 unless $ws =~ m{^ws://(127\.0\.0\.1|localhost):(\d+)(/devtools/\S+)$}i;
  return 0 if int($2) != int($cdp_port);
  return 1;
}

sub encode_ws_frame {
  my ($opcode, $bytes) = @_;
  my $len = length($bytes);
  my $header = chr(0x80 | ($opcode & 0x0f));
  if ($len < 126) {
    $header .= chr(0x80 | $len);
  } elsif ($len <= 65535) {
    $header .= chr(0x80 | 126) . pack('n', $len);
  } else {
    my $hi = int($len / 4294967296);
    my $lo = $len % 4294967296;
    $header .= chr(0x80 | 127) . pack('NN', $hi, $lo);
  }
  my @mask = (int(rand(256)), int(rand(256)), int(rand(256)), int(rand(256)));
  my $mask_bytes = pack('C4', @mask);
  my $masked = '';
  for (my $i = 0; $i < $len; $i++) {
    $masked .= chr(ord(substr($bytes, $i, 1)) ^ $mask[$i & 3]);
  }
  return $header . $mask_bytes . $masked;
}

sub read_exact {
  my ($sock, $len) = @_;
  my $buf = '';
  while (length($buf) < $len) {
    my $n = sysread($sock, my $chunk, $len - length($buf));
    return undef if !defined($n) || $n == 0;
    $buf .= $chunk;
  }
  return $buf;
}

sub read_ws_message {
  my ($sock) = @_;
  my $full = '';
  while (1) {
    my $hdr = read_exact($sock, 2) or return undef;
    my ($b0, $b1) = unpack('C2', $hdr);
    my $fin = ($b0 & 0x80) != 0;
    my $opcode = $b0 & 0x0f;
    my $masked = ($b1 & 0x80) != 0;
    my $len = $b1 & 0x7f;
    if ($len == 126) {
      my $ext = read_exact($sock, 2) or return undef;
      $len = unpack('n', $ext);
    } elsif ($len == 127) {
      my $ext = read_exact($sock, 8) or return undef;
      my ($hi, $lo) = unpack('NN', $ext);
      $len = $hi * 4294967296 + $lo;
    }
    my $mask_key = $masked ? (read_exact($sock, 4) or return undef) : '';
    my $payload = $len > 0 ? (read_exact($sock, $len) or return undef) : '';
    if ($masked && $len > 0) {
      my @m = unpack('C4', $mask_key);
      my $out = '';
      for (my $i = 0; $i < $len; $i++) {
        $out .= chr(ord(substr($payload, $i, 1)) ^ $m[$i & 3]);
      }
      $payload = $out;
    }
    if ($opcode == 0x8) {
      return undef;
    } elsif ($opcode == 0x9) {
      syswrite($sock, encode_ws_frame(0xA, $payload));
      next;
    } elsif ($opcode == 0xA) {
      next;
    }
    $full .= $payload;
    last if $fin;
  }
  return $full;
}

sub ws_connect {
  my ($ws_url) = @_;
  $ws_url =~ m{^ws://(127\.0\.0\.1|localhost):(\d+)(/.*)$}i or return undef;
  my ($host, $p, $path) = ($1, int($2), $3);
  my $sock = IO::Socket::INET->new(
    PeerAddr => $host,
    PeerPort => $p,
    Proto    => 'tcp',
    Timeout  => 3
  ) or return undef;
  binmode($sock);

  my $raw_key = '';
  $raw_key .= chr(int(rand(256))) for 1..16;
  my $ws_key = encode_base64($raw_key, '');

  my $req = "GET $path HTTP/1.1\r\n"
    . "Host: $host:$p\r\n"
    . "Upgrade: websocket\r\n"
    . "Connection: Upgrade\r\n"
    . "Sec-WebSocket-Key: $ws_key\r\n"
    . "Sec-WebSocket-Version: 13\r\n\r\n";
  syswrite($sock, $req);

  my $resp = '';
  while ($resp !~ /\r\n\r\n/) {
    my $n = sysread($sock, my $c, 1);
    last if !defined($n) || $n == 0;
    $resp .= $c;
    last if length($resp) > 8192;
  }
  if ($resp !~ m{^HTTP/1\.[01]\s+101\b}i) {
    close $sock;
    return undef;
  }
  return $sock;
}

sub ws_call {
  my ($sock, $id_ref, $method, $params) = @_;
  my $id = ++$$id_ref;
  my $json = encode_json({ id => $id, method => $method, params => ($params || {}) });
  syswrite($sock, encode_ws_frame(0x1, $json));

  while (1) {
    my $raw = read_ws_message($sock);
    return undef unless defined $raw;
    my $msg = eval { decode_json($raw) };
    next unless ref($msg) eq 'HASH';
    if (defined $msg->{id} && $msg->{id} == $id) {
      return $msg;
    }
  }
}

print "[cdp-zh/perl] 等待 Antigravity CDP 端口 127.0.0.1:$port ...\n";
my $deadline = time() + $wait_seconds;
my $ever_connected = 0;
my $consecutive_failures = 0;
my %attached;
my %ignored;

$SIG{INT} = sub {
  for my $ctx (values %attached) { close $ctx->{sock} if $ctx->{sock}; }
  exit 0;
};
$SIG{TERM} = $SIG{INT};

while (1) {
  my $targets = http_get_json($port, '/json/list');
  if (ref($targets) eq 'ARRAY') {
    $ever_connected = 1;
    $consecutive_failures = 0;

    for my $t (@$targets) {
      next unless is_hub_target($t, $port);
      my $tid = $t->{id} or next;
      next if $attached{$tid} || $ignored{$tid};

      my $sock = ws_connect($t->{webSocketDebuggerUrl});
      if (!$sock) {
        warn "[cdp-zh/perl] 连接失败 ($t->{url})\n";
        next;
      }

      my $id_counter = 0;
      my $chk = ws_call($sock, \$id_counter, 'Runtime.evaluate', {
        expression    => $PREFLIGHT_EXPR,
        returnByValue => JSON::PP::true
      });
      my $is_hub = ($chk && $chk->{result} && $chk->{result}->{result} && $chk->{result}->{result}->{value}) ? 1 : 0;
      if (!$is_hub) {
        $ignored{$tid} = 1;
        close $sock;
        next;
      }

      ws_call($sock, \$id_counter, 'Page.enable', {});
      ws_call($sock, \$id_counter, 'Runtime.enable', {});
      my $res = ws_call($sock, \$id_counter, 'Runtime.evaluate', {
        expression    => $payload,
        returnByValue => JSON::PP::true
      });
      my $status = eval { $res->{result}->{result}->{value}->{status} } || 'ok';
      print "[cdp-zh/perl] 已挂载 Hub 页面 ($t->{url}): $status\n";
      $attached{$tid} = { sock => $sock, id_ref => \$id_counter, url => $t->{url} };
    }

    if ($once && scalar(keys %attached) > 0) {
      for my $ctx (values %attached) { close $ctx->{sock} if $ctx->{sock}; }
      exit 0;
    }

    # 非阻塞检查已挂载页面的导航/刷新事件，并保持连接存活
    for my $tid (keys %attached) {
      my $ctx = $attached{$tid};
      my $sel = IO::Select->new($ctx->{sock});
      while ($sel->can_read(0.05)) {
        my $raw = read_ws_message($ctx->{sock});
        if (!defined $raw) {
          close $ctx->{sock};
          delete $attached{$tid};
          last;
        }
        my $msg = eval { decode_json($raw) };
        next unless ref($msg) eq 'HASH';
        my $m = $msg->{method} // '';
        if ($m eq 'Page.frameNavigated' || $m eq 'Runtime.executionContextCreated') {
          my $chk = ws_call($ctx->{sock}, $ctx->{id_ref}, 'Runtime.evaluate', {
            expression    => $PREFLIGHT_EXPR,
            returnByValue => JSON::PP::true
          });
          my $ok = ($chk && $chk->{result} && $chk->{result}->{result}->{value}) ? 1 : 0;
          if ($ok) {
            ws_call($ctx->{sock}, $ctx->{id_ref}, 'Runtime.evaluate', {
              expression    => $payload,
              returnByValue => JSON::PP::true
            });
          }
        }
      }
    }
  } else {
    if (!$ever_connected) {
      if (time() > $deadline) {
        die "[cdp-zh/perl] 超时：未检测到 127.0.0.1:$port 上的 Antigravity CDP 接口。\n";
      }
    } else {
      $consecutive_failures++;
      if ($consecutive_failures >= 3 && scalar(keys %attached) == 0) {
        print "[cdp-zh/perl] 检测到 Antigravity 已关闭，注入器自动退出。\n";
        exit 0;
      }
    }
  }

  sleep(0.8);
}
