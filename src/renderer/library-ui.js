'use strict';

window.createLibrary = function ({ el, state, pm, syncHeight, append, selectField, status, close }) {
  let domains = [];
  let personal = { favorites: [], recent: [], custom: [] };
  let items = [];
  const byId = new Map();
  const normalize = text => text.normalize('NFKC').toLowerCase();
  let section = 'dev';
  let group = '';
  let preview = null;
  let editing = null;
  let removing = false;
  let selected = new Set();
  const composer = el('lib-composer');
  const values = new Map();
  const placeholder = /\{\{([^{}\n]{1,60})\}\}/g;
  const chosen = () => [...selected].map(id => byId.get(id)).filter(Boolean);
  const fields = rows => new Set(rows.flatMap(row => [...row.insert.matchAll(placeholder)].map(match => match[1])));
  const isComposing = () => !composer.classList.contains('is-hidden');
  const search = el('library-search');
  const list = el('library-items');
  const form = el('library-form');
  const hidden = (node, off) => node.classList.toggle('is-hidden', off);

  function index() {
    byId.clear();
    const custom = { id: 'custom', name: '我的', groups: [{ id: '', name: '自定义', items: personal.custom }] };
    for (const d of [...domains, custom]) {
      for (const g of d.groups) for (const i of g.items) {
        byId.set(i.id, {
          ...i, domain: d.id, group: g.id, groupName: g.name, title: normalize(i.label),
          key: normalize([i.label, i.hint, ...(i.tags || []), g.name, d.name, i.insert].join(' '))
        });
      }
    }
    items = [...byId.values()];
  }
  function matches(input) {
    const words = normalize(input.trim()).split(/\s+/);
    const favorite = new Set(personal.favorites);
    const recent = new Map(personal.recent.map((id, rank) => [id, 30 - rank]));
    const found = [];
    for (const item of items) {
      if (!words.every(word => item.key.includes(word))) continue;
      const label = item.title;
      const score = (label === words[0] ? 500 : label.startsWith(words[0]) ? 200 : label.includes(words[0]) ? 100 : 0)
        + (favorite.has(item.id) ? 50 : 0) + (recent.get(item.id) || 0);
      found.push({ item, score });
    }
    return found.sort((a, b) => b.score - a.score).map(result => result.item);
  }
  async function change(action) {
    try {
      personal = await pm.personal(action);
      if (action.type === 'save' || action.type === 'delete') index();
      return true;
    } catch (err) {
      const message = err.message.split('Error: ').pop();
      el('lib-error').textContent = el('lib-info').textContent = message;
      if (!state.libraryOpen) status(message, 'error');
      return false;
    }
  }
  function used(ids) { return change({ type: 'used', ids }); }

  function button(parent, label, cls, active, click) {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = label;
    b.className = cls + (active ? ' is-active' : '');
    b.setAttribute('aria-pressed', String(active));
    b.onclick = click;
    parent.append(b);
    return b;
  }
  function show(item) {
    if (preview === item) return;
    preview = item;
    el('lib-title').textContent = item ? item.label : '暂无词条';
    el('lib-content').textContent = item ? item.insert : '切换分区或添加自己的词条';
    el('lib-content').scrollTop = 0;
    hidden(el('lib-edit'), item?.domain !== 'custom');
    hidden(el('lib-favorite'), !item);
    const starred = personal.favorites.includes(item?.id);
    el('lib-favorite').textContent = starred ? '★ 已收藏' : '☆ 收藏';
    el('lib-favorite').setAttribute('aria-pressed', String(starred));
  }
  function updateActions() {
    el('lib-apply').disabled = !selected.size;
    el('lib-apply').textContent = selected.size ? '加入草稿 · ' + selected.size : '加入草稿';
    hidden(el('lib-reset'), !selected.size);
    const names = fields(chosen());
    for (const key of values.keys()) if (!names.has(key)) values.delete(key);
    hidden(el('lib-compose'), !names.size && selected.size < 2);
    el('lib-compose').textContent = names.size ? '填写模板' : '组合预览';
    el('lib-info').textContent = selected.size ? '按序组合' : list.querySelectorAll('.lib-card').length + ' 条 · 可多选';
    const order = new Map([...selected].map((id, i) => [id, i + 1]));
    for (const card of list.querySelectorAll('.lib-card')) {
      const n = order.get(card.dataset.id);
      card.setAttribute('aria-pressed', String(!!n));
      card.firstElementChild.dataset.order = n || '';
    }
  }
  function render(keep) {
    const q = search.value.trim();
    const tabs = el('library-domains');
    tabs.replaceChildren();
    const sections = [...domains, { id: 'favorites', name: '收藏' }, { id: 'recent', name: '最近' }, { id: 'custom', name: '我的' }];
    for (const d of sections) {
      button(tabs, d.name, 'lib-tab', !q && section === d.id, () => {
        section = d.id; group = ''; search.value = ''; render();
      });
    }
    const groups = el('library-groups');
    groups.replaceChildren();
    const domain = domains.find(d => d.id === section);
    hidden(groups, !!q || !domain);
    if (domain && !q) {
      group ||= domain.groups[0].id;
      for (const g of domain.groups) {
        button(groups, g.name, 'lib-subtab', group === g.id, () => { group = g.id; render(); });
      }
    }
    let values;
    if (q) values = matches(q);
    else if (section === 'recent' || section === 'favorites') {
      values = personal[section].map(id => byId.get(id)).filter(Boolean);
    } else values = items.filter(i => i.domain === section && (!group || i.group === group));
    const scroll = list.scrollTop;
    const frag = document.createDocumentFragment();
    for (const i of values) {
      const entry = document.createElement('div');
      entry.className = 'lib-entry';
      frag.append(entry);
      const card = button(entry, '', 'lib-card', selected.has(i.id), () => {
        if (selected.has(i.id)) selected.delete(i.id);
        else selected.add(i.id);
        show(i); updateActions();
      });
      card.dataset.id = i.id;
      card.title = i.insert;
      const label = document.createElement('span');
      label.className = 'lib-card-label';
      label.textContent = i.label;
      const hint = document.createElement('span');
      hint.className = 'lib-card-hint';
      hint.textContent = i.hint;
      card.append(label, hint);
      card.onfocus = () => show(i);
      card.onpointerenter = () => { if (!selected.size && section !== 'custom' && !list.contains(document.activeElement)) show(i); };
      const starred = personal.favorites.includes(i.id);
      const star = button(entry, starred ? '★' : '☆', 'lib-card-favorite', starred, async () => {
        if (await change({ type: 'favorite', id: i.id })) render(i.id);
      });
      star.title = (starred ? '取消收藏 ' : '收藏 ') + i.label;
      star.setAttribute('aria-label', star.title);
    }
    list.replaceChildren(frag);
    if (!values.length) {
      const empty = document.createElement('div');
      empty.className = 'lib-empty';
      empty.textContent = q ? '换个关键词，或用空格分隔多个词' : section === 'favorites' ? '点击词条上的 ☆ 加入收藏' :
        section === 'custom' ? '选择「＋ 自定义」创建常用模板' : '用过的词条会出现在这里';
      list.append(empty);
    }
    list.scrollTop = keep ? scroll : 0;
    preview = undefined;
    show(values.find(i => i.id === keep) || values[0] || null);
    updateActions();
    syncHeight();
  }
  function edit(item) {
    editing = item || null;
    removing = false;
    el('lib-form-title').textContent = item ? '编辑自定义词条' : '新建自定义词条';
    el('lib-label').value = item?.label || '';
    el('lib-insert').value = item?.insert || '';
    el('lib-error').textContent = '';
    el('lib-delete').textContent = '删除';
    hidden(el('lib-delete'), !item);
    hidden(form, false);
    hidden(el('library-browse'), true);
    el('lib-label').focus();
  }
  function browse() {
    hidden(composer, true);
    hidden(form, true);
    hidden(el('library-browse'), false);
    render();
    search.focus({ preventScroll: true });
  }
  function combine(rows) {
    const parts = rows.map(i => i.insert.replace(placeholder, (raw, name) => values.get(name) || raw));
    return parts.join(parts.some(text => text.includes('\n')) ? '\n' : '；');
  }
  function clearFields() {
    values.clear();
    el('lib-values').replaceChildren();
    el('lib-output').textContent = '';
  }
  function compose() {
    const rows = chosen();
    if (!rows.length) return;
    const names = fields(rows);
    const area = el('lib-values');
    area.replaceChildren();
    const update = () => {
      el('lib-output').textContent = combine(rows);
      const missing = [...names].filter(name => !values.get(name)).length;
      el('lib-count').textContent = rows.length + ' 条' + (missing ? ' · ' + missing + ' 项留空将保留占位符' : '');
    };
    for (const name of names) {
      const label = document.createElement('label');
      label.textContent = name;
      const input = document.createElement('textarea');
      input.className = 'input';
      input.placeholder = '可留空';
      input.autocomplete = 'off';
      input.spellcheck = false;
      input.value = values.get(name) || '';
      input.oninput = () => { values.set(name, input.value); update(); };
      label.append(input);
      area.append(label);
    }
    update();
    hidden(el('library-browse'), true);
    hidden(composer, false);
    (area.querySelector('textarea') || el('lib-output')).focus();
  }
  el('lib-compose').onclick = compose;
  el('lib-back').onclick = browse;
  el('lib-confirm').onclick = apply;
  function apply() {
    if (!selected.size || state.streaming) return;
    const rows = chosen();
    if (!rows.length) return;
    const start = append(combine(rows));
    close();
    status('已加入 ' + rows.length + ' 条');
    el('draft').focus({ preventScroll: true });
    selectField(1, start);
    used(rows.map(i => i.id));
  }
  el('lib-apply').onclick = apply;
  el('lib-reset').onclick = () => { selected.clear(); updateActions(); };
  el('lib-create').onclick = () => edit();
  el('lib-edit').onclick = () => edit(preview);
  el('lib-cancel').onclick = browse;
  el('lib-favorite').onclick = async () => {
    if (!preview) return;
    const id = preview.id;
    if (await change({ type: 'favorite', id })) render(id);
  };
  el('lib-delete').onclick = async () => {
    if (!removing) { removing = true; el('lib-delete').textContent = '确认删除'; return; }
    const id = editing.id;
    if (!await change({ type: 'delete', id })) return;
    selected.delete(id);
    browse();
  };
  form.onsubmit = async event => {
    event.preventDefault();
    el('lib-save').disabled = true;
    const saved = await change({ type: 'save', id: editing?.id, label: el('lib-label').value, insert: el('lib-insert').value });
    el('lib-save').disabled = false;
    if (!saved) return;
    section = 'custom'; group = ''; search.value = ''; browse();
  };
  search.oninput = e => { if (!e.isComposing) render(); };
  list.onkeydown = event => {
    if (event.isComposing || !event.target.matches('.lib-card')) return;
    const cards = [...list.querySelectorAll('.lib-card')];
    const columns = getComputedStyle(list).gridTemplateColumns.split(' ').length;
    const step = { ArrowRight: 1, ArrowLeft: -1, ArrowUp: -columns, ArrowDown: columns }[event.key];
    if (!step) return;
    event.preventDefault();
    const index = cards.indexOf(event.target) + step;
    if (index < 0) search.focus();
    else cards[index]?.focus();
  };
  search.onkeydown = event => {
    if (event.isComposing) return;
    if (event.key === 'ArrowDown' || (event.key === 'Enter' && !event.ctrlKey)) {
      event.preventDefault();
      const first = list.querySelector('button');
      if (event.key === 'Enter') first?.click();
      else first?.focus();
    }
  };
  return {
    init(lib, data) {
      domains = lib;
      if (data) personal = data;
      index();
    },
    open() { selected.clear(); search.value = ''; browse(); },
    clearFields,
    focus() { if (!isComposing() && form.classList.contains('is-hidden')) search.focus({ preventScroll: true }); },
    key(e) {
      if (e.key === 'Escape' && isComposing()) { e.preventDefault(); browse(); return true; }
      const editing = !form.classList.contains('is-hidden');
      if (e.key === 'Escape' && !editing && search.value) {
        e.preventDefault();
        search.value = '';
        render();
        search.focus();
        return true;
      }
      if (e.key === 'Escape' && editing) { e.preventDefault(); browse(); return true; }
      if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
        e.preventDefault();
        if (editing) form.requestSubmit(); else apply();
        return true;
      }
      return e.key !== 'Escape';
    },
    matches, used
  };
};
