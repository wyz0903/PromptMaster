'use strict';

const { randomUUID } = require('node:crypto');
const { jsonFile } = require('./storage');
const { getLibrary } = require('../library');

const known = new Set(getLibrary().flatMap(d => d.groups.flatMap(g => g.items.map(i => i.id))));
const clean = v => typeof v === 'string' ? v.trim() : '';

function createCollection(file) {
  const db = jsonFile(file);
  return (action = {}) => db.serial(async () => {
    const { custom = [], favorites = [], recent = [] } = await db.read();
    if (![custom, favorites, recent].every(Array.isArray)) throw new Error('个人词库格式有误');
    const data = { custom, favorites, recent };
    const exists = id => known.has(id) || custom.some(i => i.id === id);
    const id = action.id;
    switch (action.type) {
      case undefined: return data;
      case 'save': {
        const label = clean(action.label);
        const insert = clean(action.insert);
        if (!label || !insert || label.length > 32 || insert.length > 1500) throw new Error('请填写名称和内容，最多 32 / 1500 字');
        if (custom.some(i => i.id !== id && i.label === label)) throw new Error('自定义词条已重名');
        const item = { id: id || randomUUID(), label, insert, hint: insert.slice(0, 60), type: 'block' };
        if (!id) custom.unshift(item);
        else {
          const pos = custom.findIndex(i => i.id === id);
          if (pos === -1) throw new Error('词条不存在');
          custom[pos] = item;
        }
        break;
      }
      case 'delete':
        if (!custom.some(i => i.id === id)) throw new Error('只能删除自己的词条');
        data.custom = custom.filter(i => i.id !== id);
        data.favorites = favorites.filter(v => v !== id);
        data.recent = recent.filter(v => v !== id);
        break;
      case 'favorite':
        if (!exists(id)) throw new Error('词条不存在');
        data.favorites = favorites.includes(id) ? favorites.filter(v => v !== id) : [id, ...favorites];
        break;
      case 'used': {
        const ids = [...new Set(action.ids)];
        if (!ids.length || !ids.every(exists)) throw new Error('词条不存在');
        data.recent = [...ids.reverse(), ...recent.filter(v => !ids.includes(v))].slice(0, 30);
        break;
      }
      default: throw new Error('未知词库操作');
    }
    await db.write(data);
    return data;
  });
}

module.exports = { createCollection };
