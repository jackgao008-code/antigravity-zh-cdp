/**
 * Antigravity 2.x 浏览器端 DOM 汉化引擎（通过 CDP 动态注入，不修改原安装包）。
 * 兼容浏览器全局变量模式与 Node.js 单元测试导出模式。
 */
(function (root, factory) {
  const api = factory();
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
  if (typeof window !== 'undefined') {
    window.__agyZhEngine = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const SKIP_TAGS = new Set([
    'SCRIPT', 'STYLE', 'NOSCRIPT', 'CODE', 'PRE', 'KBD', 'SAMP',
    'VAR', 'SVG', 'MATH', 'MJX-CONTAINER', 'INPUT', 'TEXTAREA'
  ]);

  const PROTECTED_CLASSES = [
    'monaco-editor', 'editor-instance', 'hljs', 'shiki', 'prism',
    'codemirror', 'line-content', 'gutter', 'codeblock', 'code-block',
    'code-line', 'view-line', 'xterm', 'xterm-rows', 'xterm-screen',
    'xterm-accessibility', 'katex', 'katex-display', 'katex-html',
    'mjx-container', 'thought-content', 'thinking-content', 'thought-box',
    'group/user-input-step', 'user-message', 'cursor-edit', 'cursor-text',
    'input-area', 'chat-input'
  ];

  const PROTECTED_TESTIDS = new Set([
    'user-message-content',
    'markdown-code-block-preview',
    'automation-instructions-markdown'
  ]);

  const UI_MARKDOWN_CHROME_TESTIDS = new Set([
    'toast-notification',
    'nux-card'
  ]);

  const EFFORT_MAP = {
    Low: '低',
    Medium: '中',
    High: '高',
    Extra: '超高',
    Max: '最高'
  };

  const CJK_RE = /[\u4e00-\u9fff]/;
  const ASCII_LETTER_RE = /[A-Za-z]/;
  const PATH_OR_URL_RE = /^(?:https?:\/\/|file:\/\/|\/|~\/|\.\/|[A-Za-z]:\\)/i;

  /**
   * 从正则源码中提取稳定的纯字母词作为 O(1) 预过滤关键词，降低正则扫描开销。
   */
  function extractLiteralHint(source) {
    // 若顶层存在未分组的 | 分支，不提取单侧提示词，避免漏匹配
    let depth = 0;
    let inClass = false;
    for (let i = 0; i < source.length; i++) {
      const ch = source[i];
      if (ch === '\\') { i++; continue; }
      if (ch === '[' && !inClass) inClass = true;
      else if (ch === ']' && inClass) inClass = false;
      else if (!inClass) {
        if (ch === '(') depth++;
        else if (ch === ')' && depth > 0) depth--;
        else if (ch === '|' && depth === 0) return null;
      }
    }
    // 剔除字符组、分组和转义序列后，寻找最长的纯字母单词（>= 4 字符）
    const stripped = source
      .replace(/\\./g, ' ')
      .replace(/\[[^\]]*\]/g, ' ')
      .replace(/\(\?[^)]*\)/g, ' ');
    const words = stripped.match(/[A-Za-z]{4,}/g);
    if (!words || words.length === 0) return null;
    // 排除紧跟 ? 或 * 量词的可选词
    let best = null;
    for (const w of words) {
      const idx = source.indexOf(w);
      const nextCh = idx >= 0 ? source[idx + w.length] : '';
      if (nextCh === '?' || nextCh === '*') continue;
      if (!best || w.length > best.length) best = w;
    }
    return best ? best.toLowerCase() : null;
  }

  /**
   * 将词典编译为高效查询结构。
   */
  function compileDictionary(dictData) {
    const lowerMap = new Map();
    const exact = (dictData && dictData.exact) || {};
    for (const key of Object.keys(exact)) {
      const lk = key.toLowerCase();
      if (!lowerMap.has(lk)) {
        lowerMap.set(lk, exact[key]);
      }
    }

    const patterns = [];
    const rawPatterns = (dictData && dictData.patterns) || [];
    for (const item of rawPatterns) {
      if (!item || !item.source || typeof item.target !== 'string') continue;
      try {
        const regex = new RegExp(item.source, item.flags || 'u');
        patterns.push({
          regex,
          target: item.target,
          hint: extractLiteralHint(item.source)
        });
      } catch {
        // 忽略非法正则条目
      }
    }

    return { lowerMap, patterns };
  }

  function formatDurationCn(str) {
    return String(str).trim()
      .replace(/^<\s*1\s*m(?:in(?:ute)?s?)?$/i, '不到 1 分钟')
      .replace(/(\d+)\s*d(?:ays?)?\b/gi, '$1 天 ')
      .replace(/(\d+)\s*h(?:(?:ou)?rs?)?\b/gi, '$1 小时 ')
      .replace(/(\d+)\s*m(?:in(?:ute)?s?)?\b(?!\s*o)/gi, '$1 分钟 ')
      .replace(/(\d+)\s*s(?:ec(?:ond)?s?)?\b/gi, '$1 秒 ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  /**
   * 保留原文首尾空白，仅替换中间核心文案。
   */
  function preserveWhitespace(rawText, trimmed, translated) {
    if (rawText === trimmed) return translated;
    const idx = rawText.indexOf(trimmed);
    if (idx === -1) return translated;
    return rawText.slice(0, idx) + translated + rawText.slice(idx + trimmed.length);
  }

  /**
   * 创建字符串翻译函数（带容量受限缓存与模型后缀/重置时长快捷规则）。
   */
  function createTranslator(dictData) {
    const compiled = compileDictionary(dictData);
    const cache = new Map();
    const MAX_CACHE = 4000;

    function setCache(key, val) {
      if (cache.size >= MAX_CACHE) {
        const firstKey = cache.keys().next().value;
        if (firstKey !== undefined) cache.delete(firstKey);
      }
      cache.set(key, val);
    }

    function translateCore(trimmed) {
      if (!trimmed || trimmed.length > 260) return null;
      if (!ASCII_LETTER_RE.test(trimmed)) return null;
      if (CJK_RE.test(trimmed)) return null;
      if (PATH_OR_URL_RE.test(trimmed)) return null;

      if (cache.has(trimmed)) {
        return cache.get(trimmed);
      }

      const lower = trimmed.toLowerCase();
      let result = compiled.lowerMap.get(lower) || null;

      if (!result) {
        // 专项高频动态文案：模型推理强度与配额重置倒计时
        const effortMatch = /^([^\r\n·]{2,80}) · (Low|Medium|High|Extra|Max)$/.exec(trimmed);
        if (effortMatch) {
          result = effortMatch[1] + ' · ' + EFFORT_MAP[effortMatch[2]];
        } else {
          const resetMatch = /^Resets in\s+(.+)$/i.exec(trimmed);
          if (resetMatch) {
            result = '将在 ' + formatDurationCn(resetMatch[1]) + '后重置';
          }
        }
      }

      if (!result) {
        for (let i = 0; i < compiled.patterns.length; i++) {
          const p = compiled.patterns[i];
          if (p.hint && !lower.includes(p.hint)) continue;
          const m = p.regex.exec(trimmed);
          if (m) {
            result = p.target.replace(/\$([1-9])/g, (_, idx) => {
              const g = m[Number(idx)];
              return g !== undefined ? g : '';
            });
            break;
          }
        }
      }

      setCache(trimmed, result);
      return result;
    }

    function translateText(rawText) {
      if (typeof rawText !== 'string') return rawText;
      const trimmed = rawText.trim();
      const translated = translateCore(trimmed);
      if (!translated) return rawText;
      return preserveWhitespace(rawText, trimmed, translated);
    }

    return { translateText, translateCore };
  }

  function hasProtectedClass(el) {
    if (!el.classList) return false;
    for (let i = 0; i < PROTECTED_CLASSES.length; i++) {
      if (el.classList.contains(PROTECTED_CLASSES[i])) return true;
    }
    return false;
  }

  function hasUiMarkdownChromeAncestor(el) {
    let cur = el;
    let steps = 0;
    while (cur && steps < 12) {
      if (cur.getAttribute) {
        const tid = cur.getAttribute('data-testid');
        if (tid && UI_MARKDOWN_CHROME_TESTIDS.has(tid)) return true;
      }
      cur = cur.parentElement;
      steps++;
    }
    return false;
  }

  /**
   * 检查元素自身是否处于代码区、终端、用户输入区或 AI 正文/思考链隔离带。
   */
  function isProtectedElementSelf(el) {
    if (!el || el.nodeType !== 1) return false;
    const tag = (el.tagName || '').toUpperCase();
    if (SKIP_TAGS.has(tag)) return true;
    if (el.isContentEditable) return true;
    if (hasProtectedClass(el)) return true;

    if (el.getAttribute) {
      const tid = el.getAttribute('data-testid') || '';
      if (PROTECTED_TESTIDS.has(tid)) return true;

      if (el.hasAttribute && el.hasAttribute('data-markdown-root')) {
        if (!hasUiMarkdownChromeAncestor(el)) return true;
      }

      const role = el.getAttribute('role');
      if (role === 'textbox' || role === 'code') return true;

      if (
        el.getAttribute('contenteditable') === 'true' ||
        el.getAttribute('data-lexical-editor') === 'true' ||
        el.getAttribute('data-language') ||
        el.getAttribute('data-code') ||
        el.getAttribute('data-line') ||
        el.getAttribute('data-line-number') ||
        el.getAttribute('data-agy-zh-skip') === 'true'
      ) {
        return true;
      }
    }

    // Antigravity 2.41+ 思考链折叠区：与 thinking-collapsible-trigger 同级的展开内容属于思考正文，必须跳过
    const parent = el.parentElement;
    if (parent && parent.childNodes && parent.childNodes.length >= 2) {
      const pTid = parent.getAttribute ? (parent.getAttribute('data-testid') || '') : '';
      if (pTid !== 'agent-response' && pTid !== 'conversation-view') {
        for (let i = 0; i < parent.childNodes.length; i++) {
          const sib = parent.childNodes[i];
          if (
            sib &&
            sib.nodeType === 1 &&
            (sib.tagName || '').toUpperCase() === 'BUTTON' &&
            sib.getAttribute &&
            sib.getAttribute('data-testid') === 'thinking-collapsible-trigger'
          ) {
            if (el !== sib) return true;
          }
        }
      }
    }

    return false;
  }

  /**
   * 沿祖先链判断当前节点是否允许翻译。
   */
  function shouldSkipElement(el) {
    let cur = el;
    let depth = 0;
    while (cur && depth < 32) {
      if (cur.nodeType === 1 && isProtectedElementSelf(cur)) return true;
      cur = cur.parentElement;
      depth++;
    }
    return false;
  }

  /**
   * 在浏览器页面中安装 DOM 汉化观察器与诊断接口。
   */
  function installInBrowser(dictData) {
    if (typeof window === 'undefined' || typeof document === 'undefined') return { status: 'no-dom' };
    if (window.__agyZhInstalled) return { status: 'already-installed' };
    window.__agyZhInstalled = true;

    const { translateText, translateCore } = createTranslator(dictData);
    const originalTextMap = new WeakMap();
    const ATTRS = ['placeholder', 'title', 'aria-label'];
    let enabled = true;

    function processTextNode(node) {
      if (!enabled || !node || node.nodeType !== 3) return;
      const parent = node.parentElement;
      if (!parent || shouldSkipElement(parent)) return;
      const cur = node.nodeValue;
      const next = translateText(cur);
      if (next !== cur) {
        if (!originalTextMap.has(node)) originalTextMap.set(node, cur);
        node.nodeValue = next;
      }
    }

    function processAttributes(el) {
      if (!enabled || !el || el.nodeType !== 1 || shouldSkipElement(el)) return;
      if (!el.getAttribute || !el.setAttribute) return;
      for (let i = 0; i < ATTRS.length; i++) {
        const attr = ATTRS[i];
        const val = el.getAttribute(attr);
        if (val) {
          const next = translateText(val);
          if (next !== val) el.setAttribute(attr, next);
        }
      }
    }

    function scanTree(rootEl) {
      if (!enabled || !rootEl) return;
      if (rootEl.nodeType === 3) {
        processTextNode(rootEl);
        return;
      }
      if (rootEl.nodeType !== 1) return;
      if (shouldSkipElement(rootEl)) return;

      processAttributes(rootEl);
      const walker = document.createTreeWalker(rootEl, 1 | 4, null);
      let node = walker.nextNode();
      while (node) {
        if (node.nodeType === 1) {
          if (shouldSkipElement(node)) {
            // 跳过受保护容器内部所有后代，直接前进到同级或之后节点
            let next = node.nextSibling;
            let p = node.parentNode;
            while (!next && p && p !== rootEl) {
              next = p.nextSibling;
              p = p.parentNode;
            }
            if (!next) break;
            walker.currentNode = next;
            node = next;
            continue;
          }
          processAttributes(node);
        } else if (node.nodeType === 3) {
          processTextNode(node);
        }
        node = walker.nextNode();
      }
    }

    const pendingRoots = new Set();
    let scheduled = false;

    function flushPending() {
      scheduled = false;
      const targets = Array.from(pendingRoots);
      pendingRoots.clear();
      for (let i = 0; i < targets.length; i++) {
        const t = targets[i];
        if (t && t.isConnected) scanTree(t);
      }
    }

    function scheduleRoot(node) {
      if (!enabled || !node) return;
      pendingRoots.add(node);
      if (!scheduled) {
        scheduled = true;
        if (typeof requestAnimationFrame === 'function') {
          requestAnimationFrame(flushPending);
        } else {
          setTimeout(flushPending, 16);
        }
      }
    }

    const observer = new MutationObserver((mutations) => {
      if (!enabled) return;
      for (let i = 0; i < mutations.length; i++) {
        const m = mutations[i];
        if (m.type === 'characterData') {
          scheduleRoot(m.target);
        } else if (m.type === 'attributes') {
          processAttributes(m.target);
        } else if (m.type === 'childList') {
          for (let j = 0; j < m.addedNodes.length; j++) {
            scheduleRoot(m.addedNodes[j]);
          }
        }
      }
    });

    const startObserve = () => {
      if (!document.body) {
        setTimeout(startObserve, 50);
        return;
      }
      scanTree(document.body);
      observer.observe(document.body, {
        childList: true,
        subtree: true,
        characterData: true,
        attributes: true,
        attributeFilter: ATTRS
      });
    };

    startObserve();

    window.__agyZhControl = {
      rescan() {
        if (document.body) scanTree(document.body);
      },
      disable() {
        enabled = false;
      },
      enable() {
        enabled = true;
        if (document.body) scanTree(document.body);
      },
      collectUntranslated() {
        if (!document.body) return [];
        const missed = new Set();
        const walker = document.createTreeWalker(document.body, 4, null);
        let n = walker.nextNode();
        while (n) {
          const p = n.parentElement;
          if (p && !shouldSkipElement(p)) {
            const t = (n.nodeValue || '').trim();
            if (
              t &&
              t.length <= 140 &&
              ASCII_LETTER_RE.test(t) &&
              !CJK_RE.test(t) &&
              !PATH_OR_URL_RE.test(t) &&
              !translateCore(t)
            ) {
              missed.add(t);
            }
          }
          n = walker.nextNode();
        }
        return Array.from(missed);
      }
    };

    return { status: 'installed' };
  }

  return {
    extractLiteralHint,
    compileDictionary,
    createTranslator,
    isProtectedElementSelf,
    shouldSkipElement,
    installInBrowser
  };
});
