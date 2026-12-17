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
    const lines = raw.replace(/\r\n?/g, '\n').split('\n');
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
    // Bound work for large pasted documents, preserving the unchanged ends.
    const a = Array.from(before), b = Array.from(after);
    let start = 0, end = 0;
    while (start < a.length && a[start] === b[start]) start++;
    while (end < Math.min(a.length, b.length) - start && a.at(-end - 1) === b.at(-end - 1)) end++;
    const x = a.slice(start, a.length - end), y = b.slice(start, b.length - end);
    const out = [];
    function add(kind, text) {
      if (!text) return;
      if (out.at(-1)?.kind === kind) out.at(-1).text += text;
      else out.push({ kind, text });
    }
    add('span', a.slice(0, start).join(''));
    if (!x.length || !y.length || x.length * y.length > 1000000 || x.length + y.length > 8000) {
      add('del', x.join(''));
      add('ins', y.join(''));
    } else {
      const dp = Array.from({ length: x.length + 1 }, () => new Uint16Array(y.length + 1));
      for (let i = x.length - 1; i >= 0; i--) {
        for (let j = y.length - 1; j >= 0; j--) {
          dp[i][j] = x[i] === y[j] ? 1 + dp[i + 1][j + 1] : Math.max(dp[i + 1][j], dp[i][j + 1]);
        }
      }
      let i = 0, j = 0;
      while (i < x.length || j < y.length) {
        if (x[i] === y[j]) { add('span', x[i++]); j++; }
        else if (j === y.length || (i < x.length && dp[i+1][j] >= dp[i][j+1])) add('del', x[i++]);
        else add('ins', y[j++]);
      }
    }
    add('span', a.slice(a.length - end).join(''));
    return out;
  }

  const api = { markers, splitResponse, diff };
  if (typeof module !== 'undefined') module.exports = api;
  else window.PMText = api;
})();
