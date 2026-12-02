const $=s=>document.querySelector(s),view=$('#view');
const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const pretty=v=>JSON.stringify(v,null,2);
async function api(path,method='GET',data){const r=await fetch('/api'+path,{method,...(data instanceof FormData?{body:data}:data===undefined?{}:{headers:{'Content-Type':'application/json'},body:pretty(data)})});const v=await r.json();if(!r.ok)throw Error(pretty(v));return v;}
function notice(v,error=false){$('#notice').className=error?'error':'';$('#notice').textContent=typeof v==='string'?v:pretty(v);}
function act(id,fn){$(id).onclick=async()=>{try{await fn();}catch(e){notice(e.message,true);}};}
function editor(id,value){return `<textarea id="${id}" spellcheck="false" aria-label="${id}">${esc(pretty(value))}</textarea>`;}
const read=id=>JSON.parse($('#'+id).value);
let current='nodes';
async function show(tab){current=tab;notice('');document.querySelectorAll('nav button').forEach(b=>b.classList.toggle('active',b.dataset.tab===tab));$('#title').textContent=$(`[data-tab="${tab}"]`).textContent;view.innerHTML='正在加载…';
if(tab==='nodes'){
view.innerHTML='<div class="toolbar"><input id="q" placeholder="搜索规则"><input id="layer" placeholder="层 ID"><select id="status"><option value="">全部状态</option><option>DRAFT</option><option>ACTIVE</option><option>DEPRECATED</option></select><input id="tag" placeholder="标签"><button id="filter">筛选</button><button id="new">新建规则</button></div><div id="list"></div><div id="detail"></div>';
async function list(){
  const params=new URLSearchParams(['q','layer','status','tag'].map(key=>[key,$('#'+key).value]));
  const nodes=await api('/nodes?'+params);
  if(current!=='nodes')return;
  $('#list').innerHTML=nodes.map(node=>`<article>
    <span class="badge">${esc(node.status)}</span> <span class="muted">${esc(node.layer)} · ${esc(node.id)}</span>
    <h3>${esc(node.title)}</h3><p class="rule-preview">${esc(node.body.slice(0,200))}${node.body.length>200?'…':''}</p>
    <button data-edit="${esc(node.id)}">编辑 / 审核</button>
  </article>`).join('')||'<p>没有匹配节点</p>';
  $('#list').querySelectorAll('[data-edit]').forEach(button=>{
    button.onclick=()=>openEditor(button.dataset.edit).catch(error=>notice(error.message,true));
  });
}

async function openEditor(id){
  const detail=$('#detail');
  const rules=await api('/nodes');
  if(!detail.isConnected)return;
  const node=rules.find(rule=>rule.id===id);
  if(id&&!node)throw Error('规则已不存在');
  edit(node,rules);
}

function edit(node,rules){
  const existing=!!node;
  node=node||{id:'RULE-'+Date.now(),layer:'business-baseline',title:'新规则',level:'INVARIANT',status:'DRAFT',
    tags:[],citation:{source:'',clause:''},relations:{depends_on:[],conflicts_with:[]},body:''};
  const {relations,...fields}=node;
  const selected={
    depends_on:[...new Set(relations.depends_on)],
    conflicts_with:[...new Set(relations.conflicts_with)],
  };
  const names=new Map(rules.map(rule=>[rule.id,rule.title]));
  const relationTypes=[['depends_on','依赖规则'],['conflicts_with','冲突规则']];
  $('#detail').innerHTML=`<article>
    <h2>规则编辑</h2>
    <p class="editor-help">在 body 正文写清适用场景和约束。启用审核的逻辑层会先保存待审草稿，已发布版本继续生效至修订发布。</p>
    ${editor('node',fields)}
    <div class="rule-relations">${relationTypes.map(([type,label])=>`<details id="${type}">
      <summary>${label} <span class="badge" data-count></span></summary>
      <div data-relation-content></div>
    </details>`).join('')}</div>
    <div class="toolbar"><button id="save">保存</button>${existing?`
      ${node.status==='ACTIVE'?'':'<button id="approve">发布已保存的规则</button>'}
      <a download href="/api/rules/export/${encodeURIComponent(node.id)}">导出 Markdown</a>
      <button id="deprecate">停用规则</button><button class="danger" id="delete">删除</button>`:''}
    </div>
  </article>`;

  function renderRelations(type,label){
    const section=$('#'+type);
    const ids=selected[type];
    const available=rules.filter(rule=>rule.id!==node.id&&!ids.includes(rule.id));
    section.querySelector('[data-count]').textContent=ids.length+' 条';
    const content=section.querySelector('[data-relation-content]');
    content.innerHTML=`
      ${ids.length?`<ul>${ids.map(id=>`<li>
        <code>${esc(id)}</code><span>${esc(names.get(id)??'规则不存在')}</span>
        <button type="button" data-remove="${esc(id)}" aria-label="移除规则 ${esc(id)}">移除</button>
      </li>`).join('')}</ul>`:'<p class="muted">暂无关联规则</p>'}
      ${available.length?`<div class="toolbar">
        <select aria-label="选择${label}"><option value="">选择规则</option>
          ${available.map(rule=>`<option value="${esc(rule.id)}">${esc(rule.id)} · ${esc(rule.title)}</option>`).join('')}
        </select>
        <button type="button" data-add>添加</button>
      </div>`:''}`;
    content.querySelectorAll('[data-remove]').forEach(button=>{
      button.onclick=()=>{
        selected[type]=ids.filter(id=>id!==button.dataset.remove);
        renderRelations(type,label);
      };
    });
    const add=content.querySelector('[data-add]');
    if(add)add.onclick=()=>{
      const id=content.querySelector('select').value;
      if(id){ids.push(id);renderRelations(type,label);}
    };
  }
  for(const [type,label] of relationTypes)renderRelations(type,label);

  act('#save',async()=>{
    const path=existing?'/nodes/'+encodeURIComponent(node.id):'/nodes';
    const saved=await api(path,existing?'PUT':'POST',{...read('node'),relations:selected});
    await list();
    if(current!=='nodes')return;
    await openEditor(saved.id);
    notice(saved.status==='DRAFT'?'已保存草稿。':'规则已发布。');
  });
  if(existing){
    const path='/nodes/'+encodeURIComponent(node.id);
    for(const [id,status] of [['approve','ACTIVE'],['deprecate','DEPRECATED']]){
      if($('#'+id))act('#'+id,async()=>{
        await api(path+'/status','PATCH',{status});
        await list();
        if(current!=='nodes')return;
        await openEditor(node.id);
        notice(status==='ACTIVE'?'发布成功，MCP 已可查询。':'规则已停用。');
      });
    }
    act('#delete',async()=>{
      if(confirm('删除此规则？')){
        const result=await api(path,'DELETE');
        if(current!=='nodes')return;
        notice(result);
        $('#detail').innerHTML='';
        await list();
      }
    });
  }
}
act('#filter',list);
act('#new',()=>openEditor());
await list();
}else if(tab==='miner'){
const layers=await api('/config/layers');view.innerHTML='<article><h2>文档拆卡 · Document Miner</h2><p class="muted">与 mine:doc 相同的提取流程。目标层的审核设置决定提取后进入待审队列还是直接发布。</p><label>文件 <input id="file" type="file" accept=".md,.txt,.pdf,.docx"></label><label>目标层 <select id="upload-layer">'+layers.layers.map(l=>`<option value="${esc(l.id)}">${esc(l.name)}</option>`).join('')+'</select></label><label>标签 <input id="tags" placeholder="policy, membership"></label><label>来源名称 <input id="source"></label><label>生效日期 <input id="date" type="date"></label><button id="upload">上传并提取规则</button><button id="review-upload" hidden>前往待审规则</button><pre id="result"></pre></article>';act('#upload',async()=>{const file=$('#file').files[0];if(!file)throw Error('请选择文档');const form=new FormData();form.append('file',file);form.append('layer',$('#upload-layer').value);form.append('tags',pretty($('#tags').value.split(',').map(t=>t.trim()).filter(Boolean)));if($('#source').value)form.append('sourceName',$('#source').value);if($('#date').value)form.append('effectiveDate',$('#date').value);notice('正在提取文档…');const result=await api('/miner/upload','POST',form);$('#result').textContent=pretty(result);const pending=result.nodes.filter(n=>n.status==='DRAFT').length;$('#review-upload').hidden=pending===0;notice(`提取完成，共 ${result.nodes.length} 张规则卡，其中 ${pending} 张待审核。`);});act('#review-upload',async()=>{await show('nodes');$('#status').value='DRAFT';$('#filter').click();});
 }else if(tab==='exchange'){
  view.innerHTML=`<article>
    <h2>导入结构化规则</h2>
    <p class="muted">选择带 YAML 文件头的 Markdown 或本系统导出的 ZIP。导入保留规则 ID，并按目标层的审核设置处理。</p>
    <label>规则文件 <input id="exchange-file" type="file" accept=".md,.zip"></label>
    <div class="toolbar">
      <button id="import-rules">导入规则</button>
      <button id="review-import" hidden>查看待审规则</button>
    </div>
  </article><article>
    <h2>导出规则包</h2>
    <p class="muted">ZIP 包含逻辑层配置和规则 Markdown。对有待审修订的规则，规则包导出当前已发布版本。</p>
    <a href="/api/rules/export" download>下载 ZIP</a>
  </article>`;
  act('#import-rules',async()=>{
    const file=$('#exchange-file').files[0];
    if(!file)throw Error('请选择规则文件');
    const button=$('#import-rules');
    button.disabled=true;
    try{
      const response=await fetch('/api/rules/import?'+new URLSearchParams({filename:file.name}),{method:'POST',body:file});
      const result=await response.json();
      if(!response.ok)throw Error(result.error);
      if(current!=='exchange')return;
      $('#review-import').hidden=result.pending===0;
      notice(`导入完成：新增 ${result.created}，修订 ${result.revised}，跳过 ${result.skipped}。待审核 ${result.pending}，已发布 ${result.published}。`);
    }finally{button.disabled=false;}
  });
  act('#review-import',async()=>{await show('nodes');$('#status').value='DRAFT';$('#filter').click();});
}else if(tab==='config'){
const [layers,model]=await Promise.all([api('/config/layers'),api('/config/model')]);
view.innerHTML='<article><h2>逻辑层配置</h2>'+editor('layers',layers)+'<button id="save-layers">保存层配置</button></article><article><h2>OpenAI 兼容模型</h2><p class="muted">apiKey 为 ******** 时保留原密钥，设置为空字符串会清除密钥。enabled=false 使用本地检索。</p>'+editor('model',model)+'<button id="save-model">保存模型配置</button></article>';
for(const id of ['layers','model'])act('#save-'+id,async()=>notice(await api('/config/'+id,'PUT',read(id))));
}else{
view.innerHTML='<article><h2>查询测试 Playground</h2><p class="muted">输入查询词、标签或代码路径。适用场景与约束可在返回的规则正文中查看。</p>'+editor('query',{query:'',tags:[],limit:30})+'<button id="run">执行查询</button><pre id="output"></pre></article><article><h2>知识库校验与索引</h2><div class="toolbar"><button id="lint">运行 Schema Linter</button><button id="rebuild">重建索引</button></div><pre id="lint-output"></pre></article>';act('#run',async()=>{$('#output').textContent=pretty(await api('/query','POST',read('query')));});act('#lint',async()=>{$('#lint-output').textContent=pretty(await api('/lint'));});act('#rebuild',async()=>{$('#lint-output').textContent=pretty(await api('/index/rebuild','POST'));});
}}
document.querySelectorAll('[data-tab]').forEach(b=>b.onclick=()=>show(b.dataset.tab).catch(e=>notice(e.message,true)));show(current).catch(e=>notice(e.message,true));
