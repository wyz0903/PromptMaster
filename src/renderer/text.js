'use strict';

(() => {
  function markers(draft = '') {
    let n = 0;
    while (true) {
      const pair = ['SUGGESTIONS', 'TERMS'].map(k => '---' + k + (n || '') + '---');
      if (!pair.some(m => draft.includes(m))) return pair;
      n++;
    }
  }

  function splitResponse(raw, pair, final) {
    const [tips, terms] = pair;
    if (raw.includes('\r')) raw = raw.replace(/\r\n?/g, '\n');
    if (!raw.includes(tips) && !raw.includes(terms)) {
      if (!final) {
        const line = raw.lastIndexOf('\n');
        const last = raw.slice(line + 1).trim();
        if (last && (tips.startsWith(last) || terms.startsWith(last))) raw = line < 0 ? '' : raw.slice(0, line);
      }
      return [final ? raw.trim() : raw.trimStart(), '', ''];
    }
    const lines = raw.split('\n');
    if (!final) {
      const last = lines.at(-1).trim();
      if (last && pair.some(m => m.startsWith(last) && m !== last)) lines.pop();
    }
    const parts = [[], [], []];
    let phase = 0;
    for (const line of lines) {
      if (!phase && line.trim() === tips) phase = 1;
      else if (phase < 2 && line.trim() === terms) phase = 2;
      else parts[phase].push(line);
    }
    const body = parts[0].join('\n');
    return [final ? body.trim() : body.trimStart(), parts[1].join('\n'), parts[2].join('\n')];
  }

  function diff(before, after) {
    const out = [];
    let budget = 1000000;
    function add(kind, text) {
      if (!text) return;
      if (out.at(-1)?.kind === kind) out.at(-1).text += text;
      else out.push({ kind, text });
    }
    function compare(a, b, lines) {
      if (a === b) return add('span', a);
      const min = Math.min(a.length, b.length);
      let start = 0, end = 0;
      while (start < min && a.charCodeAt(start) === b.charCodeAt(start)) start++;
      if (start && /[\uD800-\uDBFF]/.test(a[start - 1])) start--;
      while (end < min - start && a.charCodeAt(a.length - 1 - end) === b.charCodeAt(b.length - 1 - end)) end++;
      if (end && /[\uDC00-\uDFFF]/.test(a.at(-end))) end--;
      add('span', a.slice(0, start));
      const left = a.slice(start, a.length - end), right = b.slice(start, b.length - end);
      const area = left.length * right.length;
      if (area && area <= budget && left.length + right.length <= 8000) {
        budget -= area;
        const x = Array.from(left), y = Array.from(right);
        const w = y.length + 1;
        const dp = new Uint16Array((x.length + 1) * w);
        for (let i = x.length - 1; i >= 0; i--) {
          for (let j = y.length - 1; j >= 0; j--) {
            const k = i * w + j;
            dp[k] = x[i] === y[j] ? 1 + dp[k + w + 1] : Math.max(dp[k + w], dp[k + 1]);
          }
        }
        let i = 0, j = 0;
        while (i < x.length || j < y.length) {
          const k = i * w + j;
          if (x[i] === y[j]) { add('span', x[i++]); j++; }
          else if (j === y.length || (i < x.length && dp[k + w] >= dp[k + 1])) add('del', x[i++]);
          else add('ins', y[j++]);
        }
      } else if (lines && area && left.includes('\n') && right.includes('\n') && left.length + right.length < 500000) {
        // Match intact lines, then spend the remaining character budget only on edited runs.
        // A sticky match stops at the unterminated final line instead of rescanning each suffix.
        const line = /[^\n]*\n/gy;
        const positions = new Map();
        for (const m of right.matchAll(line)) {
          positions.set(m[0], positions.has(m[0]) ? -1 : m.index);
        }
        let i = 0, j = 0;
        for (const m of left.matchAll(line)) {
          const at = positions.get(m[0]);
          if (at === undefined || at < j || !m[0].trim()) continue;
          compare(left.slice(i, m.index), right.slice(j, at), false);
          add('span', m[0]);
          i = m.index + m[0].length;
          j = at + m[0].length;
        }
        compare(left.slice(i), right.slice(j), false);
      } else {
        add('del', left);
        add('ins', right);
      }
      if (end) add('span', a.slice(-end));
    }
    compare(before, after, true);
    return out;
  }

  const api = { markers, splitResponse, diff };
  if (typeof module !== 'undefined') module.exports = api;
  else window.PMText = api;
})();
