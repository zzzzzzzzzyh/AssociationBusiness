const $ = (selector, root = document) => root.querySelector(selector);
const view = $('#view');
const drawer = $('#drawer');
const states = { DRAFT: '待审核', ACTIVE: '已发布', DEPRECATED: '已停用' };
const importMethods = { manual: '手动添加', mcp: 'MCP 提交', document: '文档导入', code: '代码提取', package: '规则包导入' };
const creationDate = value => value ? new Date(value).toLocaleDateString('zh-CN') : '未知';
const pages = {
  nodes: ['规则库', '查找、编辑和审核各逻辑层的业务规则。'],
  miner: ['文档提取', '从政策和业务文档生成待审核的规则草稿。'],
  query: ['检索与校验', '试查业务规则，检查索引。'],
  config: ['逻辑层配置', '管理逻辑层、规则等级和审核设置。'],
  model: ['模型配置', '配置对话模型和向量模型。'],
  exchange: ['导入与导出', '交换结构化规则或整组规则。'],
};
const esc = value => String(value ?? '').replace(/[&<>"']/g, char => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
}[char]));
const pretty = value => JSON.stringify(value, null, 2);
const separated = value => String(value ?? '').split(/[,，\n]/).map(s => s.trim()).filter(Boolean);
const values = form => Object.fromEntries(new FormData(form));
const option = (value, label) => `<option value="${esc(value)}">${esc(label)}</option>`;
const layerOptions = layers => layers.map(layer => option(layer.id, layer.name)).join('');
const field = (label, control, wide = false) => `<label class="field${wide ? ' wide' : ''}">${label}${control}</label>`;
const input = (name, value = '', attributes = '') => `<input name="${name}" value="${esc(value)}" ${attributes}>`;
const area = (name, value = '', rows = 3) => `<textarea name="${name}" rows="${rows}">${esc(value)}</textarea>`;
const checkbox = (name, label, checked) => `<label class="check"><input type="checkbox" name="${name}" ${checked ? 'checked' : ''}>${label}</label>`;
const toggle = (name, label, checked, controls) => `<label class="check switch-row">
  <input type="checkbox" class="switch" role="switch" name="${name}" aria-controls="${controls}" ${checked ? 'checked' : ''}>
  ${label}
</label>`;
const badge = status => `<span class="pill ${esc(status.toLowerCase())}">${esc(states[status])}</span>`;
const tags = list => `<span class="tags">${list.map(tag => `<span class="pill tag">${esc(tag)}</span>`).join('')}</span>`;

const tagEditor = (suggestionId = '') => `<div class="tag-editor wide" data-tag-editor role="group" aria-label="业务标签">
  <span class="field">业务标签</span>
  <div class="tags" data-tag-items aria-label="已添加的业务标签"></div>
  <div class="tag-input-wrap">
    <div class="tag-entry">
      <input data-tag-input aria-label="输入业务标签" placeholder="输入标签，按回车添加"
        ${suggestionId ? `role="combobox" aria-expanded="false" aria-controls="${suggestionId}" aria-autocomplete="list" autocomplete="off"` : ''}>
      <button type="button" class="tag-add" data-tag-add aria-label="添加标签" title="添加标签" disabled>+</button>
    </div>
    ${suggestionId ? `<div id="${suggestionId}" class="tag-suggestions" role="listbox" aria-label="匹配的业务标签" hidden></div>` : ''}
  </div>
</div>`;

const uniqueTags = rules => [...new Set(rules.flatMap(rule => rule.tags))].sort();

function suggestTags(available, term, chosen) {
  const matching = available.filter(tag => !chosen.includes(tag) && tag.toLowerCase().includes(term));
  return matching.sort((a, b) => Number(b.toLowerCase().startsWith(term)) - Number(a.toLowerCase().startsWith(term))).slice(0, 8);
}

function bindTagEditor(form, initial = [], { suggestions, onChange } = {}) {
  const editor = $('[data-tag-editor]', form);
  const list = $('[data-tag-items]', editor);
  const entry = $('[data-tag-input]', editor);
  const add = $('[data-tag-add]', editor);
  const popup = $('.tag-suggestions', editor);
  let selected = [...new Set(initial)];
  let matches = [];
  let active = -1;
  let composing = false;
  const read = () => [...new Set([...selected, ...separated(entry.value)])];
  function syncEntry() {
    add.disabled = !separated(entry.value).length;
  }
  function render() {
    list.innerHTML = selected.map((tag, index) => `<span class="pill tag tag-item">
      <span>${esc(tag)}</span><button type="button" data-tag-remove="${index}" aria-label="移除标签 ${esc(tag)}">×</button>
    </span>`).join('');
  }
  function hideSuggestions() {
    if (!popup) return;
    popup.hidden = true;
    matches = [];
    active = -1;
    entry.setAttribute('aria-expanded', 'false');
    entry.removeAttribute('aria-activedescendant');
  }
  function showSuggestions() {
    if (!popup) return;
    hideSuggestions();
    const term = entry.value.split(/[,，\n]/).at(-1).trim().toLowerCase();
    if (!term) return;
    matches = suggestions(term, selected);
    if (!matches.length) return;
    popup.innerHTML = matches.map((tag, index) =>
      `<div id="${popup.id}-option-${index}" role="option" aria-selected="false" data-suggestion="${index}">${esc(tag)}</div>`).join('');
    popup.hidden = false;
    entry.setAttribute('aria-expanded', 'true');
  }
  function commit(suggestion) {
    const pending = suggestion === undefined ? separated(entry.value) :
      [...separated(entry.value.replace(/[^,，\n]*$/, '')), suggestion];
    const next = [...new Set([...selected, ...pending])];
    const changed = next.length !== selected.length;
    selected = next;
    entry.value = '';
    syncEntry();
    hideSuggestions();
    render();
    if (changed) onChange?.([...selected]);
    return [...selected];
  }
  add.addEventListener('mousedown', event => event.preventDefault());
  add.onclick = () => { commit(); entry.focus(); };
  function updateEntry() {
    syncEntry();
    if (/[,，]$/.test(entry.value) && !add.disabled) commit();
    else showSuggestions();
  }
  entry.addEventListener('compositionstart', () => {
    composing = true;
    hideSuggestions();
  });
  entry.addEventListener('compositionend', () => {
    composing = false;
    queueMicrotask(() => {
      if (!composing && document.activeElement === entry) updateEntry();
      else syncEntry();
    });
  });
  entry.addEventListener('input', event => {
    if (!composing && !event.isComposing) updateEntry();
  });
  entry.addEventListener('keydown', event => {
    if (composing || event.isComposing || event.keyCode === 229) return;
    if (event.key === 'Enter' || event.key === ',' || event.key === '，') {
      event.preventDefault();
      commit(event.key === 'Enter' ? matches[active] : undefined);
    } else if (event.key === 'Escape' && matches.length) {
      event.preventDefault();
      hideSuggestions();
    } else if (matches.length && ['ArrowDown', 'ArrowUp'].includes(event.key)) {
      event.preventDefault();
      const direction = event.key === 'ArrowDown' ? 1 : -1;
      active = active < 0 ? (direction === 1 ? 0 : matches.length - 1) :
        (active + direction + matches.length) % matches.length;
      [...popup.children].forEach((option, index) => option.setAttribute('aria-selected', String(index === active)));
      const option = popup.children[active];
      entry.setAttribute('aria-activedescendant', option.id);
      option.scrollIntoView({ block: 'nearest' });
    }
  });
  if (popup) {
    entry.addEventListener('focus', showSuggestions);
    entry.addEventListener('blur', hideSuggestions);
    popup.addEventListener('mousedown', event => {
      if (event.target.closest('[data-suggestion]')) event.preventDefault();
    });
    popup.onclick = event => {
      const option = event.target.closest('[data-suggestion]');
      if (option) commit(matches[Number(option.dataset.suggestion)]);
    };
  }
  list.onclick = event => {
    const button = event.target.closest('[data-tag-remove]');
    if (!button) return;
    selected.splice(Number(button.dataset.tagRemove), 1);
    render();
    onChange?.([...selected]);
    showSuggestions();
    entry.focus();
  };
  render();
  return { read, commit, clear() { selected = []; entry.value = ''; syncEntry(); hideSuggestions(); render(); } };
}

async function api(path, method = 'GET', data, signal) {
  const options = { method, signal };
  if (data instanceof FormData || data instanceof Blob) options.body = data;
  else if (data !== undefined) {
    options.headers = { 'Content-Type': 'application/json' };
    options.body = JSON.stringify(data);
  }
  const response = await fetch('/api' + path, options);
  const result = await response.json();
  if (!response.ok) {
    const issues = result.lint?.errors ?? result.index?.lint?.errors ?? [];
    let message = result.error || '请求失败，请重试。';
    try {
      const details = JSON.parse(message);
      if (Array.isArray(details)) message = details.map(issue => `${issue.path.join('.')} ${issue.message}`).join('；');
    } catch { /* Most errors already contain a plain-text message. */ }
    throw Error([message, ...issues.map(issue => issue.message)].join(' · '));
  }
  return result;
}

function feedback(target, message = '', error = false) {
  target.hidden = !message;
  target.className = 'feedback' + (error ? ' error' : '');
  target.textContent = message;
}

async function run(control, target, task, busyLabel = '处理中…') {
  const form = control.form;
  const buttons = form ? [...form.querySelectorAll('button:not(:disabled)')] : [control];
  if (control.disabled) return;
  const label = control.textContent;
  buttons.forEach(button => { button.disabled = true; });
  control.textContent = busyLabel;
  feedback(target);
  try { await task(); }
  catch (error) { feedback(target, error.message, true); }
  finally {
    control.textContent = label;
    buttons.forEach(button => { button.disabled = false; });
  }
}

const ruleFilters = { q: '', layer: '', tags: [], status: '' };
const rulePath = id => '/nodes/' + encodeURIComponent(id);

async function rules(page, actions) {
  const [config, initial] = await Promise.all([api('/config/layers'), api('/nodes')]);
  if (!page.isConnected) return;
  let nodes = initial;
  let pageNumber = 1;
  let pageSize = 20;
  let pageCount = 1;
  let visible = [];
  let batchRunning = false;
  const selected = new Set();
  const batchLabels = { publish: '发布', deprecate: '停用', delete: '删除' };
  const { layers } = config;
  const names = new Map(layers.map(layer => [layer.id, layer.name]));
  actions.innerHTML = '<a class="button" href="#miner">↑ 导入文档</a><button class="primary" id="new-rule">＋ 新建规则</button>';
  page.innerHTML = `<div class="stats" aria-label="按状态筛选"></div>
    <section class="panel list-panel" aria-label="规则列表">
      <div class="filters">
        ${field('搜索规则', input('q', ruleFilters.q, 'type="search" placeholder="标题、编号或正文"'))}
        ${field('逻辑层', `<select name="layer">${option('', '全部逻辑层')}${layerOptions(layers)}</select>`)}
        ${tagEditor('rule-tag-suggestions')}
      </div>
      <div class="list-toolbar">
        <label class="check"><input type="checkbox" data-select-page>全选本页</label>
        <span class="muted" data-selected-count aria-live="polite"></span>
        <div class="actions" data-batch-actions hidden>
          <button type="button" data-batch="publish">批量发布</button>
          <button type="button" data-batch="deprecate">批量停用</button>
          <button type="button" class="danger" data-batch="delete">批量删除</button>
          <button type="button" class="quiet" data-deselect>取消选择</button>
        </div>
      </div>
      <div class="rule-header" aria-hidden="true"><div class="rule-columns"><span>规则</span><span>逻辑层</span><span>状态</span><span>标签</span></div></div>
      <div class="rule-list"></div>
      <div class="list-footer">
        <span class="muted" data-page-summary aria-live="polite"></span>
        <div class="actions">
          ${field('每页条数', '<select name="pageSize"><option value="10">10 条</option><option value="20" selected>20 条</option><option value="50">50 条</option><option value="100">100 条</option></select>')}
          <button type="button" data-page-step="-1">上一页</button>
          <button type="button" data-page-step="1">下一页</button>
        </div>
      </div>
    </section>`;
  const stats = $('.stats', page);
  const list = $('.rule-list', page);
  const layerSelect = $('[name=layer]', page);
  const selectPage = $('[data-select-page]', page);
  const batchActions = $('[data-batch-actions]', page);
  layerSelect.value = ruleFilters.layer;
  ruleFilters.layer = layerSelect.value;

  let availableTags = uniqueTags(nodes);
  const tagFilter = bindTagEditor(page, ruleFilters.tags, {
    suggestions: (term, chosen) => suggestTags(availableTags, term, chosen),
    onChange: tags => {
      ruleFilters.tags = tags;
      resetSelection();
      refresh();
    },
  });

  function batchIds(action) {
    return nodes.filter(node => selected.has(node.id) && (
      action === 'delete' || (action === 'publish' && node.status !== 'ACTIVE') ||
      (action === 'deprecate' && node.status === 'ACTIVE')
    )).map(node => node.id);
  }

  function updateSelection() {
    const count = visible.filter(node => selected.has(node.id)).length;
    selectPage.checked = count > 0 && count === visible.length;
    selectPage.indeterminate = count > 0 && count < visible.length;
    selectPage.disabled = batchRunning || !visible.length;
    $('[data-selected-count]', page).textContent = selected.size ? `已选 ${selected.size} 条` : '';
    batchActions.hidden = !selected.size;
    $('[data-deselect]', batchActions).disabled = batchRunning;
    for (const button of batchActions.querySelectorAll('[data-batch]')) {
      const action = button.dataset.batch;
      const size = batchIds(action).length;
      button.disabled = batchRunning || !size;
      button.textContent = `批量${batchLabels[action]}${size ? '（' + size + '）' : ''}`;
    }
    for (const checkbox of list.querySelectorAll('[data-select-rule]')) {
      checkbox.checked = selected.has(checkbox.dataset.selectRule);
      checkbox.disabled = batchRunning;
    }
  }

  function refresh() {
    const { q, layer, tags: requiredTags, status } = ruleFilters;
    const keyword = q.trim().toLowerCase();
    stats.innerHTML = [['', '全部规则'], ...Object.entries(states)].map(([key, label]) => {
      const count = nodes.filter(node => !key || node.status === key).length;
      return `<button class="stat" data-status="${key}" aria-pressed="${status === key}"><span>${label}</span><strong>${count}</strong></button>`;
    }).join('');
    const filtered = nodes.filter(node => {
      const searchable = [node.id, node.title, node.body, ...node.tags].join(' ').toLowerCase();
      return (!status || node.status === status) && (!layer || node.layer === layer) &&
        requiredTags.every(tag => node.tags.includes(tag)) && searchable.includes(keyword);
    });
    pageCount = Math.max(1, Math.ceil(filtered.length / pageSize));
    pageNumber = Math.min(pageNumber, pageCount);
    const start = (pageNumber - 1) * pageSize;
    visible = filtered.slice(start, start + pageSize);
    list.innerHTML = visible.map(node => `<div class="rule-row">
      <input type="checkbox" data-select-rule="${esc(node.id)}" aria-label="选择规则 ${esc(node.title)}">
      <button type="button" class="rule-columns rule-open" data-rule="${esc(node.id)}">
        <span class="rule-name"><strong>${esc(node.title)}</strong><small>${esc(node.id)}</small></span>
        <span class="rule-layer">${esc(names.get(node.layer) ?? node.layer)}</span>
        ${badge(node.status)}${tags(node.tags)}
      </button>
    </div>`).join('') || `<div class="empty"><p>${nodes.length ? '当前筛选条件下没有规则。' : '规则库还没有内容。'}</p>
      ${nodes.length ? '<button class="quiet" data-clear>清除筛选</button>' : ''}</div>`;
    $('[data-page-summary]', page).textContent = filtered.length
      ? `第 ${pageNumber}/${pageCount} 页 · 第 ${start + 1}–${start + visible.length} 条 · 共 ${filtered.length} 条`
      : '共 0 条';
    $('[data-page-step="-1"]', page).disabled = pageNumber === 1;
    $('[data-page-step="1"]', page).disabled = pageNumber === pageCount;
    updateSelection();
  }

  async function reload() {
    nodes = await api('/nodes');
    const ids = new Set(nodes.map(node => node.id));
    for (const id of selected) if (!ids.has(id)) selected.delete(id);
    availableTags = uniqueTags(nodes);
    refresh();
  }

  function resetSelection() {
    pageNumber = 1;
    selected.clear();
  }

  async function runBatch(action) {
    const ids = batchIds(action);
    if (batchRunning || !ids.length) return;
    const label = batchLabels[action];
    const note = action === 'delete' ? '规则及待审修订都将被删除。' : '';
    if (!confirm(`确认${label} ${ids.length} 条规则？${note}`)) return;
    const target = $('#notice');
    batchRunning = true;
    updateSelection();
    feedback(target, `正在批量${label}…`);
    try {
      const result = await api('/rules/batch', 'POST', { ids, action });
      if (!page.isConnected) return;
      for (const id of ids) selected.delete(id);
      const message = result.ids.length ? `已${label} ${result.ids.length} 条规则。` : `没有需要${label}的规则。`;
      try {
        await reload();
        if (page.isConnected) feedback(target, message);
      } catch {
        if (page.isConnected) feedback(target, message + '列表刷新失败，请重新打开当前页面。', true);
      }
    } catch (error) {
      if (page.isConnected) feedback(target, `批量${label}失败。 ${error.message}`, true);
    } finally {
      batchRunning = false;
      if (page.isConnected) updateSelection();
    }
  }

  page.addEventListener('input', event => {
    const { name, value } = event.target;
    if (!['q', 'layer'].includes(name)) return;
    ruleFilters[name] = value;
    resetSelection();
    refresh();
  });
  page.addEventListener('change', event => {
    const control = event.target;
    if (control.name === 'pageSize') {
      pageSize = Number(control.value);
      pageNumber = 1;
      refresh();
    } else if (control === selectPage) {
      for (const node of visible) {
        if (control.checked) selected.add(node.id);
        else selected.delete(node.id);
      }
      updateSelection();
    } else if (control.hasAttribute('data-select-rule')) {
      if (control.checked) selected.add(control.dataset.selectRule);
      else selected.delete(control.dataset.selectRule);
      updateSelection();
    }
  });
  page.onclick = event => {
    const status = event.target.closest('[data-status]');
    const rule = event.target.closest('[data-rule]');
    if (status) {
      if (ruleFilters.status !== status.dataset.status) resetSelection();
      ruleFilters.status = status.dataset.status;
      refresh();
      [...stats.children].find(button => button.dataset.status === ruleFilters.status)?.focus();
    }
    if (rule) editRule(layers, nodes, nodes.find(node => node.id === rule.dataset.rule), reload);
    const step = event.target.closest('[data-page-step]');
    if (step && !step.disabled) {
      pageNumber += Number(step.dataset.pageStep);
      refresh();
    }
    const batch = event.target.closest('[data-batch]');
    if (batch && !batch.disabled) void runBatch(batch.dataset.batch);
    if (event.target.closest('[data-deselect]')) {
      selected.clear();
      updateSelection();
    }
    if (event.target.closest('[data-clear]')) {
      Object.assign(ruleFilters, { q: '', layer: '', tags: [], status: '' });
      tagFilter.clear();
      layerSelect.value = $('[name=q]', page).value = '';
      resetSelection();
      refresh();
      $('[name=q]', page).focus();
    }
  };
  $('#new-rule', actions).onclick = () => editRule(layers, nodes, null, async () => {
    Object.assign(ruleFilters, { q: '', layer: '', tags: [], status: 'DRAFT' });
    tagFilter.clear();
    layerSelect.value = $('[name=q]', page).value = '';
    resetSelection();
    await reload();
  });
  refresh();
}

function editRule(layers, rules, node, onSaved) {
  const draft = node ?? {
    id: '', title: '', status: 'DRAFT', tags: [], body: '',
    provenance: {}, relations: { depends_on: [], conflicts_with: [] },
    layer: layers.find(layer => layer.mode === 'BASELINE')?.id ?? layers[0].id,
  };
  const { provenance } = draft;
  const relations = {
    depends_on: [...new Set(draft.relations.depends_on)],
    conflicts_with: [...new Set(draft.relations.conflicts_with)],
  };
  const relationTypes = [['depends_on', '依赖规则'], ['conflicts_with', '冲突规则']];
  const ruleNames = new Map(rules.map(rule => [rule.id, rule.title]));
  drawer.innerHTML = `<form class="drawer-form">
    <header class="drawer-head"><div><h2 id="drawer-title">${node ? '编辑规则' : '新建规则'}</h2><p class="muted">${node ? esc(node.id) + ' · ' + states[node.status] : '新规则将保存为待审核草稿'}</p></div>
      <button type="button" class="quiet" data-close aria-label="关闭编辑面板">✕</button>
    </header>
    <div class="drawer-body stack">
      <div class="feedback" data-feedback role="status" hidden></div>
      <div class="fields">
        ${field('规则标题', input('title', draft.title, 'required'), true)}
        ${field('规则编号', input('id', draft.id, node ? 'readonly' : 'required pattern="[A-Za-z0-9_\\-]+" placeholder="例如 RULE-001"'))}
        ${field('逻辑层', `<select name="layer">${layerOptions(layers)}</select>`)}
        ${tagEditor('draft-tag-suggestions')}
        ${field('规则正文（Markdown）', area('body', draft.body, 7), true)}
        <p class="help wide">在正文中写清适用场景和业务约束。</p>
      </div>
      <details><summary>规则来源</summary><div class="fields">
        ${field('来源', input('source', provenance.source, 'placeholder="例如：活动报名说明"'), true)}
        ${field('创建日期', `<output>${node ? esc(creationDate(provenance.created_at)) : '保存后生成'}</output>`)}
        ${field('导入方式', `<output>${node ? esc(importMethods[provenance.method] ?? '未知') : '手动添加'}</output>`)}
      </div></details>
      <div class="rule-relations stack">${relationTypes.map(([type, label]) => `<details id="${type}">
        <summary>${label} <span class="pill tag" data-count></span></summary>
        <div class="stack" data-relation-content></div>
      </details>`).join('')}</div>
    </div>
    <footer class="drawer-foot">
      <div class="actions">${node ? `<button type="button" class="danger quiet" data-delete>删除</button>
        ${draft.status !== 'DEPRECATED' ? '<button type="button" class="quiet" data-deprecate>停用</button>' : ''}
        <a class="button" download href="/api/rules/export/${encodeURIComponent(node.id)}">导出 Markdown</a>` : ''}</div>
      <div class="actions"><button type="button" data-close>取消</button>
        <button type="submit" ${node ? '' : 'class="primary"'}>保存草稿</button>
        ${node ? '<button type="submit" class="primary" data-publish>保存并发布</button>' : ''}
      </div>
    </footer>
  </form>`;
  const form = $('form', drawer);
  const availableTags = uniqueTags(rules);
  const ruleTags = bindTagEditor(form, draft.tags, {
    suggestions: (term, chosen) => suggestTags(availableTags, term, chosen),
  });
  form.elements.layer.value = draft.layer;
  const local = $('[data-feedback]', form);
  const edits = () => pretty({ fields: values(form), tags: ruleTags.read(), relations });
  const original = edits();
  for (const [type, label] of relationTypes) {
    const section = $('#' + type, form);
    function render() {
      const ids = relations[type];
      const available = rules.filter(rule => rule.id !== draft.id && !ids.includes(rule.id));
      $('[data-count]', section).textContent = ids.length + ' 条';
      const content = $('[data-relation-content]', section);
      content.innerHTML = `
        ${ids.length ? `<ul>${ids.map(id => `<li>
          <code>${esc(id)}</code><span>${esc(ruleNames.get(id) ?? '规则不存在')}</span>
          <button type="button" class="quiet" data-remove="${esc(id)}" aria-label="移除规则 ${esc(id)}">移除</button>
        </li>`).join('')}</ul>` : '<p class="help">暂无关联规则</p>'}
        ${available.length ? `<div class="actions">
          <select aria-label="选择${label}">${option('', '选择规则')}
            ${available.map(rule => option(rule.id, rule.id + ' · ' + rule.title)).join('')}
          </select>
          <button type="button" data-add>添加</button>
        </div>` : ''}`;
      content.onclick = event => {
        const remove = event.target.closest('[data-remove]');
        if (remove) {
          relations[type] = ids.filter(id => id !== remove.dataset.remove);
          render();
        }
        if (event.target.closest('[data-add]')) {
          const id = $('select', content).value;
          if (id) { ids.push(id); render(); }
        }
      };
    }
    render();
  }
  const focusBack = document.activeElement;
  function dismiss() {
    if (edits() === original || confirm('放弃本次尚未保存的修改？')) drawer.close();
  }
  form.addEventListener('invalid', event => {
    if (event.target.closest('details')) event.target.closest('details').open = true;
  }, true);
  drawer.oncancel = event => {
    event.preventDefault();
    if (!form.querySelector('button:disabled')) dismiss();
  };
  drawer.onclose = () => {
    if (focusBack?.isConnected) focusBack.focus();
    else $('#new-rule')?.focus();
  };
  form.querySelectorAll('[data-close]').forEach(button => { button.onclick = dismiss; });
  async function finish(message) {
    drawer.close();
    feedback($('#notice'), message);
    try { await onSaved(); }
    catch { feedback($('#notice'), message + '，列表刷新失败，请重新打开当前页面。', true); }
  }
  form.onsubmit = event => {
    event.preventDefault();
    const button = event.submitter;
    const selectedTags = ruleTags.commit();
    run(button, local, async () => {
      const data = values(form);
      if (!data.title.trim()) throw Error('规则标题不能为空。');
      const payload = {
        id: data.id, title: data.title, layer: data.layer, status: 'DRAFT',
        tags: selectedTags, body: data.body,
        provenance: { source: data.source },
        relations,
      };
      const result = await api(node ? rulePath(node.id) : '/nodes', node ? 'PUT' : 'POST', payload);
      if (button.hasAttribute('data-publish')) {
        try {
          await api(rulePath(result.id) + '/status', 'PATCH', { status: 'ACTIVE' });
        } catch (error) {
          await onSaved();
          throw Error('草稿已保存，发布失败。' + error.message);
        }
        await finish('发布成功，MCP 已可查询。');
      } else await finish(node ? '草稿已保存' : '草稿已创建');
    });
  };
  const deprecate = $('[data-deprecate]', form);
  if (deprecate) deprecate.onclick = () => {
    if (confirm(`停用「${node.title}」？当前表单中未保存的编辑会丢失。`)) {
      run(deprecate, local, async () => {
        await api(rulePath(node.id) + '/status', 'PATCH', { status: 'DEPRECATED' });
        await finish('规则已停用');
      });
    }
  };
  const remove = $('[data-delete]', form);
  if (remove) remove.onclick = () => {
    if (confirm(`删除「${node.title}」？删除后无法在工作台恢复。`)) {
      run(remove, local, async () => { await api(rulePath(node.id), 'DELETE'); await finish('规则已删除'); });
    }
  };
  drawer.showModal();
  form.elements.title.focus();
}

async function miner(page) {
  const { layers } = await api('/config/layers');
  if (!page.isConnected) return;
  page.innerHTML = `<div class="two-columns">
    <form class="panel stack">
      <h2>上传文档</h2>
      <div class="file-box">${field('选择文件', input('file', '', 'type="file" accept=".md,.txt,.pdf,.docx" required'))}
        <p class="help">支持 Markdown、TXT、PDF、DOCX。单次请求上限 20 MB。</p></div>
      <div class="fields">
        ${field('目标逻辑层', `<select name="layer">${layerOptions(layers)}</select>`)}
        ${field('来源名称', input('sourceName', '', 'placeholder="默认使用文件名"'))}
        ${tagEditor()}
        <p class="help wide">选填。这里填写的标签会添加到本次导入的每张规则卡，并与模型生成的标签合并去重。</p>
      </div>
      <div class="actions"><button class="primary" type="submit">提交提取任务</button></div>
    </form>
    <section class="panel stack" aria-labelledby="document-jobs-title">
      <h2 id="document-jobs-title">文档提取任务列表</h2>
      <p class="muted" data-document-submitted role="status" hidden></p>
      <div class="document-jobs" data-document-jobs aria-live="polite"><p class="help">正在加载任务…</p></div>
      <div class="result-list" data-job-results hidden></div>
    </section>
  </div>`;
  const form = $('form', page);
  const documentTags = bindTagEditor(form);
  bindDocumentJobs(page);
  form.onsubmit = event => {
    event.preventDefault();
    const selectedTags = documentTags.commit();
    run(event.submitter, $('#notice'), async () => {
      const data = new FormData(form);
      if (data.get('file').size >= 20 * 1024 * 1024) throw Error('文件过大，请选择小于 20 MB 的文档。');
      data.set('tags', JSON.stringify(selectedTags));
      if (!String(data.get('sourceName')).trim()) data.delete('sourceName');
      const { job } = await api('/miner/upload', 'POST', data);
      if (!page.isConnected) return;
      const submitted = $('[data-document-submitted]', page);
      submitted.textContent = `${job.filename} 已加入队列。`;
      submitted.hidden = false;
      form.elements.file.value = '';
    }, '正在上传…');
  };
}

function lintResults(target, lint, heading) {
  target.innerHTML = `<h3>${esc(heading)}</h3>` + (lint.errors.length
    ? `<ul>${lint.errors.map(issue => `<li>${esc(issue.message)}</li>`).join('')}</ul>`
    : '<p class="help">校验通过。</p>');
}

async function query(page) {
  const config = await api('/config/layers');
  if (!page.isConnected) return;
  page.innerHTML = `<div class="two-columns">
    <section class="stack">
      <form class="panel stack">
        <h2>检索规则</h2>
        <div class="fields">
          ${field('检索方式', '<select name="mode"><option value="queryNodesWithContext">综合检索</option><option value="lookupByTags">按标签精确查找</option></select>')}
          ${field('检索词', input('query', '', 'placeholder="输入业务术语或场景"'), true)}
          ${field('代码路径', input('codePaths', '', 'placeholder="用逗号分隔"'), true)}
          ${tagEditor()}
          ${field('逻辑层', `<select name="layer">${option('', '全部逻辑层')}${layerOptions(config.layers)}</select>`)}
          ${field('排序候选数量', input('limit', '30', 'type="number" min="0" max="1000"'))}
          ${checkbox('includeDrafts', '包含草稿', false)}
          ${checkbox('includeGlobal', '包含全局规则', true)}
        </div>
        <div class="actions"><button class="primary" type="submit">执行检索</button></div>
      </form>
      <section class="panel stack" id="query-results" hidden></section>
    </section>
    <section class="panel stack">
      <h2>索引维护</h2><p class="help">检查规则字段与关联关系，或重新生成索引。</p>
      <div class="actions"><button data-lint>校验规则库</button><button data-rebuild>重建索引</button></div>
      <div id="lint-results" aria-live="polite"></div>
    </section>
  </div>`;
  const form = $('form', page);
  const queryTags = bindTagEditor(form);
  const output = $('#query-results', page);
  function setMode() {
    const exact = form.elements.mode.value === 'lookupByTags';
    for (const name of ['query', 'codePaths', 'layer', 'limit', 'includeDrafts']) {
      form.elements[name].disabled = exact;
      form.elements[name].closest('label').hidden = exact;
    }
    form.elements.includeGlobal.closest('label').hidden = !exact;
  }
  form.elements.mode.onchange = setMode;
  setMode();
  form.onsubmit = event => {
    event.preventDefault();
    const selectedTags = queryTags.commit();
    run(event.submitter, $('#notice'), async () => {
      const data = values(form);
      const request = { mode: data.mode, tags: selectedTags };
      if (data.mode === 'lookupByTags') request.includeGlobal = form.elements.includeGlobal.checked;
      else Object.assign(request, { query: data.query, code_paths: separated(data.codePaths), layers: data.layer ? [data.layer] : undefined,
        limit: data.limit === '' ? undefined : Number(data.limit), includeDrafts: form.elements.includeDrafts.checked });
      const result = await api('/query', 'POST', request);
      const nodes = Array.isArray(result) ? result : result.nodes;
      output.hidden = false;
      output.innerHTML = `<h2>检索结果 · ${nodes.length} 条</h2>` +
        (result.conflicts ?? []).map(item => `<div class="feedback error">${esc(item.nodes.map(node => node.title).join(' / '))}<p>${esc(item.layers.map(layer => layer.name + '（' + layer.mode + '）').join(' · '))}</p></div>`).join('') +
        nodes.map(node => `<details class="rule-result"><summary>${esc(node.title)} · ${esc(node.id)}</summary>${tags(node.tags)}
          <pre>${esc(node.body)}</pre>
          ${node.provenance.source ? `<p class="muted">来源：${esc(node.provenance.source)}</p>` : ''}
          <div class="actions"><button data-edit="${esc(node.id)}">编辑规则</button></div></details>`).join('') +
        (!nodes.length ? '<p class="help">没有匹配的规则，请检查标签或适用场景。</p>' : '');
    }, '正在检索…');
  };
  output.onclick = event => {
    const button = event.target.closest('[data-edit]');
    if (button) run(button, $('#notice'), async () => {
      const allRules = await api('/nodes');
      const rule = allRules.find(item => item.id === button.dataset.edit);
      if (!rule) throw Error('规则不存在');
      if (!page.isConnected || drawer.open) return;
      editRule(config.layers, allRules, rule, async () => {
        output.hidden = true;
      });
    }, '加载规则…');
  };
  const lintOutput = $('#lint-results', page);
  const lint = $('[data-lint]', page);
  const rebuild = $('[data-rebuild]', page);
  lint.onclick = () => run(lint, $('#notice'), async () => {
    const result = await api('/lint');
    lintResults(lintOutput, result, result.valid ? '校验结果' : '发现需要修正的问题');
  });
  rebuild.onclick = () => run(rebuild, $('#notice'), async () => {
    lintOutput.replaceChildren();
    const result = await api('/index/rebuild', 'POST');
    lintResults(lintOutput, result.lint, `索引已重建 · ${result.manifest.length} 条规则`);
  }, '正在重建…');
}


function layerEditor(layer = {}) {
  return `<fieldset class="layer-card stack">
    <legend>${esc(layer.name || '新逻辑层')}</legend>
    <div class="fields">
      ${field('名称', input('name', layer.name, 'required'))}
      ${field('规则等级', `<select name="mode">${['ADVISORY', 'GUIDANCE', 'BASELINE'].map(mode => option(mode, mode)).join('')}</select>`)}
      ${field('说明', input('description', layer.description), true)}
      ${checkbox('require_review', '规则发布前需要审核', layer.require_review !== false)}
    </div>
    <div><button type="button" class="quiet danger" data-remove-layer>移除逻辑层</button></div>
  </fieldset>`;
}

async function layerSettings(page) {
  const [config, nodes] = await Promise.all([
    api('/config/layers'), api('/nodes'),
  ]);
  if (!page.isConnected) return;
  page.innerHTML = `<form class="panel stack" id="layer-form">
      <div id="layer-list" class="stack"></div>
      <div class="actions"><button type="submit" class="primary">保存逻辑层</button><button type="button" id="add-layer">＋ 添加逻辑层</button></div>
      <div class="feedback" role="status" hidden></div>
    </form>`;
  const layerForm = $('#layer-form', page);
  const layerList = $('#layer-list', page);
  const layerFeedback = $('.feedback', layerForm);
  const used = new Set(nodes.map(node => node.layer));
  function addLayer(layer) {
    layerList.insertAdjacentHTML('beforeend', layerEditor(layer));
    const item = layerList.lastElementChild;
    if (layer?.id) item.dataset.layerId = layer.id;
    $('[name=mode]', item).value = layer?.mode ?? 'BASELINE';
    $('[data-remove-layer]', item).onclick = () => {
      if (used.has(item.dataset.layerId)) return feedback(layerFeedback, '此逻辑层下还有规则，请先移动或删除相关规则。', true);
      if (layerList.children.length === 1) return feedback(layerFeedback, '至少保留一个逻辑层。', true);
      item.remove();
      feedback(layerFeedback);
    };
    return item;
  }
  config.layers.forEach(addLayer);
  $('#add-layer', page).onclick = () => $('[name=name]', addLayer()).focus();
  layerForm.onsubmit = event => {
    event.preventDefault();
    run(event.submitter, layerFeedback, async () => {
      const items = [...layerList.children];
      const layers = items.map(item => {
        const get = name => $(`[name=${name}]`, item);
        return {
          id: item.dataset.layerId, name: get('name').value, mode: get('mode').value,
          description: get('description').value,
          require_review: get('require_review').checked,
        };
      });
      const result = await api('/config/layers', 'PUT', { ...config, layers });
      items.forEach((item, i) => {
        const { id, name } = result.layers[i];
        item.dataset.layerId = id;
        $('legend', item).textContent = name;
      });
      feedback(layerFeedback, '逻辑层已保存');
    });
  };
}

async function modelSettings(page) {
  const model = await api('/config/model');
  if (!page.isConnected) return;
  page.classList.add('stack');
  const mcpUrl = new URL('/mcp', location.origin).href;
  const kinds = [['chat', '对话模型'], ['embedding', '向量模型']];
  const modelHelp = {
    chat: '用于文档和代码提取，帮助筛选业务条款、提炼规则并建议标签。',
    embedding: '用于语义检索，将已发布规则和搜索语句转换成向量，匹配含义相近的内容。',
  };
  const checkedField = (label, name, value, attributes = '') => `<div>
    ${field(label, input(name, value, `${attributes} aria-describedby="check-${name}"`))}
    <div class="model-check" id="check-${name}" role="status" hidden></div>
  </div>`;
  const modelSection = ([kind, label]) => `<div class="stack">
    <div class="model-toggle-row">
      ${toggle(kind + 'Enabled', label, model[kind + 'Enabled'] ?? Boolean(model[kind + 'Model']), `${kind}-model-options`)}
      <span class="model-help-icon" role="img" tabindex="0" aria-label="${label}用途" aria-describedby="${kind}-model-help">i</span>
      <span class="model-help-text" id="${kind}-model-help" role="tooltip">${modelHelp[kind]}</span>
    </div>
    <div class="stack" id="${kind}-model-options">
      ${checkedField('服务地址', kind + 'BaseUrl', model[kind + 'BaseUrl'], 'type="url" placeholder="https://example.com/v1"')}
      ${checkedField('API Key', kind + 'ApiKey', '', 'type="password" autocomplete="new-password" placeholder="' + (model[kind + 'ApiKey'] ? '已配置，留空保留' : '输入 API Key') + '"')}
      ${checkedField(label + '名称', kind + 'Model', model[kind + 'Model'])}
    </div>
  </div>`;
  page.innerHTML = `<form class="panel stack" id="model-form">
    ${toggle('enabled', '启用大模型能力', model.enabled, 'model-options')}
    <div class="stack" id="model-options">
      <div class="fields">${kinds.map(modelSection).join('')}</div>
      <div class="actions"><button type="submit" class="primary">保存模型配置</button></div>
    </div>
    <div class="feedback" role="status" hidden></div>
  </form>
  <section class="panel stack mcp-setup" aria-labelledby="mcp-setup-title">
    <h2 id="mcp-setup-title">MCP 接入规范</h2>
    <h3>参考 MCP 配置</h3>
    <pre><code>{
  "mcpServers": {
    "logic-index": {
      "type": "http",
      "url": "${esc(mcpUrl)}"
    }
  }
}</code></pre>
    <h3>发给 Agent 的提示词</h3>
    <pre>请把 ${esc(mcpUrl)} 添加到当前客户端的 Streamable HTTP MCP 配置，命名为 logic-index，保留已有服务。连接后调用 list_layers 确认结果。</pre>
  </section>`;
  const modelForm = $('#model-form', page);
  const target = $('.feedback', modelForm);
  const { enabled } = modelForm.elements;
  function showCheck(control, result) {
    const status = $(`#check-${control.name}`, modelForm);
    status.hidden = !result;
    status.dataset.state = result?.status ?? '';
    if (result?.status === 'error') control.setAttribute('aria-invalid', 'true');
    else control.removeAttribute('aria-invalid');
    status.replaceChildren();
    if (!result) return;
    if (result.status === 'error') {
      const icon = document.createElement('span');
      icon.className = 'model-check-icon';
      icon.setAttribute('aria-hidden', 'true');
      icon.textContent = '!';
      status.append(icon);
    }
    status.append(result.message);
  }
  const sections = kinds.map(([kind]) => {
    const controls = modelForm.elements;
    const active = controls[kind + 'Enabled'];
    const baseUrl = controls[kind + 'BaseUrl'];
    const apiKey = controls[kind + 'ApiKey'];
    const name = controls[kind + 'Model'];
    const fields = [baseUrl, apiKey, name];
    let hasSavedKey = Boolean(model[apiKey.name]);
    let timer;
    let pending;
    function clearChecks() {
      clearTimeout(timer);
      pending?.abort();
      fields.forEach(control => showCheck(control));
    }
    function scheduleCheck() {
      clearChecks();
      if (!enabled.checked || !active.checked || !baseUrl.value.trim()) return;
      const settings = {
        kind, baseUrl: baseUrl.value.trim(), apiKey: apiKey.value.trim() || undefined,
        [name.name]: name.value.trim(),
      };
      if (!settings.apiKey && !hasSavedKey && !settings[name.name]) return;
      timer = setTimeout(async () => {
        if (!page.isConnected) return;
        const request = new AbortController();
        pending = request;
        showCheck(baseUrl, { status: 'unverified', message: '正在校验模型配置…' });
        try {
          const result = await api('/config/model/check', 'POST', settings, request.signal);
          if (request.signal.aborted || !page.isConnected) return;
          showCheck(baseUrl, result.baseUrl);
          showCheck(apiKey, result.apiKey);
          showCheck(name, result[name.name]);
        } catch {
          if (request.signal.aborted || !page.isConnected) return;
          showCheck(baseUrl, { status: 'error', message: '无法完成校验，请检查地址或重新填写后再试。' });
        }
      }, 350);
    }
    function updateOptions() {
      $(`#${kind}-model-options`, modelForm).hidden = !active.checked;
      fields.forEach(control => { control.disabled = !enabled.checked || !active.checked; });
    }
    active.addEventListener('change', () => { updateOptions(); scheduleCheck(); });
    for (const control of fields) {
      control.addEventListener('input', clearChecks);
      control.addEventListener('change', scheduleCheck);
    }
    function appendSettings(data) {
      data[active.name] = active.checked;
      if (!active.checked) return;
      data[baseUrl.name] = baseUrl.value.trim();
      data[name.name] = name.value.trim();
      if (apiKey.value.trim()) data[apiKey.name] = apiKey.value.trim();
    }
    function receiveSettings(result) {
      hasSavedKey = Boolean(result[apiKey.name]);
      if (apiKey.value.trim()) apiKey.value = '';
      apiKey.placeholder = hasSavedKey ? '已配置，留空保留' : '输入 API Key';
    }
    return { updateOptions, scheduleCheck, appendSettings, receiveSettings };
  });
  function updateModelOptions() {
    $('#model-options', modelForm).hidden = !enabled.checked;
    sections.forEach(section => section.updateOptions());
  }
  enabled.addEventListener('change', async () => {
    updateModelOptions();
    sections.forEach(section => section.scheduleCheck());
    feedback(target);
    if (enabled.checked) return;
    enabled.disabled = true;
    try {
      await api('/config/model', 'PUT', { enabled: false });
      feedback(target, '大模型能力已关闭');
    } catch (error) {
      enabled.checked = true;
      updateModelOptions();
      feedback(target, error.message, true);
    } finally {
      enabled.disabled = false;
    }
  });
  updateModelOptions();
  modelForm.onsubmit = event => {
    event.preventDefault();
    if (!enabled.checked || enabled.disabled) return;
    run(event.submitter, target, async () => {
      const data = { enabled: true };
      sections.forEach(section => section.appendSettings(data));
      enabled.disabled = true;
      try {
        const result = await api('/config/model', 'PUT', data);
        sections.forEach(section => section.receiveSettings(result));
        feedback(target, '模型配置已保存');
      } finally {
        enabled.disabled = false;
      }
    });
  };
}

function exchange(page) {
  page.innerHTML = `<div class="two-columns">
    <form class="panel stack">
      <h2>导入结构化规则</h2>
      <p class="help">支持带 YAML 文件头的 Markdown 和本系统导出的 ZIP。规则按目标层的审核设置处理。</p>
      ${field('规则文件', '<input name="file" type="file" accept=".md,.zip" required>')}
      <div class="actions"><button class="primary" type="submit">导入规则</button><a class="button" href="#nodes" data-review hidden>查看待审规则</a></div>
    </form>
    <section class="panel stack"><h2>导出规则包</h2>
      <p class="help">ZIP 包含规则和逻辑层配置。有待审修订时，规则包包含当前已发布版本。</p>
      <div><a class="button" href="/api/rules/export" download>下载 ZIP</a></div>
    </section>
  </div>`;
  const form = $('form', page);
  form.onsubmit = event => {
    event.preventDefault();
    run(event.submitter, $('#notice'), async () => {
      const file = form.elements.file.files[0];
      const result = await api('/rules/import?' + new URLSearchParams({ filename: file.name }), 'POST', file);
      if (!page.isConnected) return;
      $('[data-review]', page).hidden = result.pending === 0;
      feedback($('#notice'), `新增 ${result.created}，修订 ${result.revised}，跳过 ${result.skipped}。待审核 ${result.pending}，已发布 ${result.published}。`);
    }, '正在导入…');
  };
  $('[data-review]', page).onclick = () => {
    Object.assign(ruleFilters, { q: '', layer: '', tags: [], status: 'DRAFT' });
  };
}

function bindDocumentJobs(page) {
  const list = $('[data-document-jobs]', page);
  const results = $('[data-job-results]', page);
  const labels = { pending: '待处理', processing: '处理中', completed: '完成', failed: '失败' };
  let jobs = [];
  let snapshot;
  let openedJob;
  async function refreshJobs() {
    if (!page.isConnected) return;
    try {
      const data = await api('/miner/jobs');
      if (!page.isConnected) return;
      jobs = data.jobs;
      const next = JSON.stringify(jobs);
      if (next !== snapshot) {
        snapshot = next;
        list.innerHTML = jobs.map(job => `<div class="document-job">
          <div class="document-job-name">
            <strong>${esc(job.filename)}</strong>
            <small class="muted">${esc(new Date(job.created_at).toLocaleString('zh-CN'))}
              ${job.status === 'completed' ? ` · 共 ${job.rule_ids.length} 条规则` : ''}</small>
            ${job.error ? `<p class="document-job-error">${esc(job.error)}</p>` : ''}
          </div>
          <span class="pill job-${esc(job.status)}">${esc(labels[job.status])}</span>
          ${job.status === 'completed' && job.rule_ids.length
            ? `<button type="button" data-open-job="${esc(job.id)}">查看规则</button>` : ''}
        </div>`).join('') || '<p class="help">暂无文档提取任务。</p>';
      }
    } catch {
      if (page.isConnected) {
        snapshot = undefined;
        list.innerHTML = '<p class="help">任务列表暂时无法加载。</p>';
      }
    } finally {
      if (page.isConnected) setTimeout(refreshJobs, 2000);
    }
  }
  async function renderResults(job) {
    const nodes = await api('/nodes');
    if (!page.isConnected || openedJob !== job) return;
    const ids = new Set(job.rule_ids);
    const rules = nodes.filter(node => ids.has(node.id));
    results.hidden = false;
    results.innerHTML = `<h3>${esc(job.filename)} · 提取结果</h3>` +
      (rules.map(node => `<button type="button" data-job-rule="${esc(node.id)}">
        <span>${esc(node.title)}</span>${badge(node.status)}</button>`).join('') ||
        '<p class="help">此任务生成的规则已不在规则库中。</p>');
  }
  list.onclick = event => {
    const button = event.target.closest('[data-open-job]');
    const job = jobs.find(item => item.id === button?.dataset.openJob);
    if (!job) return;
    openedJob = job;
    run(button, $('#notice'), () => renderResults(job), '加载中…');
  };
  results.onclick = event => {
    const button = event.target.closest('[data-job-rule]');
    if (!button || !openedJob) return;
    const job = openedJob;
    run(button, $('#notice'), async () => {
      const [rules, config] = await Promise.all([api('/nodes'), api('/config/layers')]);
      const rule = rules.find(node => node.id === button.dataset.jobRule);
      if (!rule) throw Error('规则已不存在。');
      if (!page.isConnected || openedJob !== job || drawer.open) return;
      editRule(config.layers, rules, rule, () => renderResults(job));
    }, '加载中…');
  };
  void refreshJobs();
}

async function navigate() {
  const hash = location.hash.slice(1);
  const tab = Object.hasOwn(pages, hash) ? hash : 'nodes';
  const [title, description] = pages[tab];
  document.querySelectorAll('[data-tab]').forEach(link => {
    if (link.dataset.tab === tab) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  });
  $('#title').textContent = title;
  $('#description').textContent = description;
  $('#actions').replaceChildren();
  feedback($('#notice'));
  const page = document.createElement('div');
  page.innerHTML = '<p class="empty" role="status">正在加载…</p>';
  view.replaceChildren(page);
  try {
    await { nodes: rules, miner, query, config: layerSettings, model: modelSettings, exchange }[tab](page, $('#actions'));
  } catch (error) {
    if (!page.isConnected) return;
    page.innerHTML = '<section class="panel stack"><p>页面加载失败，请重试。</p><div><button>重新加载</button></div></section>';
    $('button', page).onclick = navigate;
    feedback($('#notice'), error.message, true);
  }
}

window.addEventListener('hashchange', navigate);
navigate();
