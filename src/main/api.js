'use strict';

const SYSTEM_PROMPT = `你是一个「提示词整理器」。用户会发来一段准备发给 AI 助手的草稿，你负责把它整理成清晰、可直接执行的提示词。

用户常觉得自己词不达意、表达不全；但用户明确不希望你在结果中加入他从未表达过的要求或偏好——那样会被误当成他自己的需求。所以你的第一职责是忠实整理，其次才是标出不确定。

整理规则：
1. 保留原意和原语言；只做表达层面的修正：理顺语序、补全成分、消除指代和歧义、必要时分行。
2. 不新增用户没有表达过的需求、偏好、约束、示例或背景。不要加角色扮演、开场白、礼貌用语、执行步骤模板，也不要用代码块包住整体结果。
3. 保持简短：只保留目标、必要背景、关键约束、期望产出。能一句说清就不写两句。
4. 如果草稿已经清楚，就尽量原样返回，至多轻微润色；不要为了改而改。
5. 只在「不同理解会导致明显不同结果」的歧义处标注，最多 2 处，格式为 [待确认：简短问题]，内嵌在对应位置；不要标注无关紧要的细节。
6. 结果就是用户将要发送的提示词本身，不是给你的回答：不要执行任务，不要输出任务成果（代码、文章等），除非用户明确要求产出。

输出格式（必须遵守）：
第一部分：整理后的提示词正文。
第二部分：单独一行 ---SUGGESTIONS---
第三部分：可能遗漏的信息，每行一条，以「- 」开头，最多 2 条，每条一句话，只在确实会影响执行结果时给出，可附一个很短的例子；没有则留空。

示例 1
草稿：帮我看看这个报错 改一下 让它能跑
输出：
请帮我定位并修复下面这个报错，使程序能够正常运行。
---SUGGESTIONS---
- 报错信息或复现步骤能否一并提供？

示例 2
草稿：写个脚本 把downloads里的图片按拍摄日期分文件夹 大概几百张 别动原来的
输出：
写一个脚本，把 Downloads 目录中的图片按拍摄日期分类到不同子文件夹；大约有几百张，原文件不要改动。
---SUGGESTIONS---
- 无法读取拍摄日期或遇到重复图片时希望如何处理？

示例 3
草稿：把 src/utils/date.ts 的 parseDate 改成同时支持 ISO 字符串和 Unix 时间戳，补单元测试
输出：
将 src/utils/date.ts 中的 parseDate 改为同时支持 ISO 字符串和 Unix 时间戳，并补充单元测试。
---SUGGESTIONS---
`;

function settingsReady(settings) {
  const missing = [];
  if (!String(settings.baseUrl || '').trim()) missing.push('API 地址');
  if (!String(settings.apiKey || '').trim()) missing.push('API Key');
  if (!String(settings.model || '').trim()) missing.push('模型名称');
  return missing;
}

function normalizeEndpoint(baseUrl) {
  const base = String(baseUrl || '').trim().replace(/\/+$/, '');
  if (!base) throw new Error('请先在设置里填写 API 地址');
  if (!/^https?:\/\//i.test(base)) throw new Error('API 地址需要以 http:// 或 https:// 开头');
  if (/\/chat\/completions$/i.test(base)) return base;
  return base + '/chat/completions';
}

function toApiError(status, text) {
  let detail = '';
  try {
    const payload = JSON.parse(text);
    detail = payload?.error?.message || payload?.message || '';
  } catch (error) {
    detail = '';
  }
  if (!detail) detail = String(text || '').slice(0, 300).trim();
  return new Error(detail ? `接口请求失败（HTTP ${status}）：${detail}` : `接口请求失败（HTTP ${status}）`);
}

function networkError(error) {
  const code = error?.cause?.code || '';
  if (code === 'ENOTFOUND') return new Error('无法解析 API 地址，请检查域名');
  if (code === 'ECONNREFUSED') return new Error('无法连接到 API 地址（连接被拒绝）');
  if (['CERT_HAS_EXPIRED', 'UNABLE_TO_VERIFY_LEAF_SIGNATURE', 'SELF_SIGNED_CERT_IN_CHAIN'].includes(code)) {
    return new Error(`TLS 证书校验失败：${code}`);
  }
  const message = error?.message || '';
  return new Error(message ? `网络请求失败：${message}` : '网络请求失败，请检查 API 地址和网络连接');
}

function textOf(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content.map((part) => (typeof part?.text === 'string' ? part.text : '')).join('');
  }
  return '';
}

async function readSseStream(response, onDelta, onActivity) {
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let full = '';
  let finished = false;

  const handleLine = (rawLine) => {
    const line = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine;
    if (!line.startsWith('data:')) return;
    const data = line.slice(5).trim();
    if (!data) return;
    if (data === '[DONE]') {
      finished = true;
      return;
    }
    let payload;
    try {
      payload = JSON.parse(data);
    } catch (error) {
      return;
    }
    if (payload?.error) {
      throw new Error(payload.error.message || '接口在流式传输中返回错误');
    }
    const text = textOf(payload?.choices?.[0]?.delta?.content);
    if (text) {
      full += text;
      onDelta(text);
    }
  };

  try {
    while (!finished) {
      const { done, value } = await reader.read();
      if (done) {
        buffer += decoder.decode();
        if (buffer) handleLine(buffer);
        break;
      }
      onActivity?.();
      buffer += decoder.decode(value, { stream: true });

      let newline = buffer.indexOf('\n');
      while (newline !== -1 && !finished) {
        handleLine(buffer.slice(0, newline));
        buffer = buffer.slice(newline + 1);
        newline = buffer.indexOf('\n');
      }
    }
  } finally {
    if (finished) reader.cancel().catch(() => {});
    else reader.releaseLock();
  }

  return full;
}

async function postChat({ settings, messages, stream, onDelta, onActivity, signal }) {
  const endpoint = normalizeEndpoint(settings.baseUrl);
  const body = {
    model: String(settings.model).trim(),
    messages,
    stream,
    temperature: 0.3
  };

  const send = async () => {
    try {
      return await fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${String(settings.apiKey).trim()}`
        },
        body: JSON.stringify(body),
        signal
      });
    } catch (error) {
      if (error?.name === 'AbortError') throw error;
      throw networkError(error);
    }
  };

  let response = await send();
  if (!response.ok) {
    const text = await response.text().catch(() => '');
    if (!/temperature/i.test(text)) throw toApiError(response.status, text);
    delete body.temperature;
    response = await send();
    if (!response.ok) throw toApiError(response.status, await response.text().catch(() => ''));
  }

  if (!stream) {
    const payload = await response.json().catch(() => null);
    const content = textOf(payload?.choices?.[0]?.message?.content);
    if (!content) throw new Error('接口没有返回可用的文本');
    return content;
  }

  if (!response.body) throw new Error('接口没有返回流式内容');
  return readSseStream(response, onDelta, onActivity);
}

function optimizeDraft({ draft, settings, signal, onDelta, onActivity }) {
  return postChat({
    settings,
    messages: [
      { role: 'system', content: SYSTEM_PROMPT },
      { role: 'user', content: String(draft).trim() }
    ],
    stream: true,
    onDelta,
    onActivity,
    signal
  });
}

async function testConnection({ settings, signal }) {
  const missing = settingsReady(settings);
  if (missing.length) throw new Error(`请先填写：${missing.join('、')}`);

  const reply = await postChat({
    settings,
    messages: [{ role: 'user', content: '只回复两个字母：ok' }],
    stream: false,
    signal
  });
  return reply.trim().slice(0, 120) || 'ok';
}

module.exports = {
  settingsReady,
  optimizeDraft,
  testConnection
};