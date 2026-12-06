// A made-up workspace for looking at the page while developing (`npm run dev`, then /?demo). Not in builds.
import type { RemoteChatItem, RemoteState } from '../../app/src/shared/remote-protocol';

const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString();

export const demoState: RemoteState = {
  at: ago(0),
  host: 'MacBook Pro',
  version: '0.24.0',
  projects: [
    { id: 'p1', name: 'shop' },
    { id: 'p2', name: 'trace', host: 'gpu-01' },
  ],
  teams: [
    { id: 'r1', title: '检索增强评测', projectId: 'p2', leadTaskId: 't3' },
    { id: 'r2', title: '长上下文压缩', projectId: 'p2', leadTaskId: 't10' },
  ],
  tasks: [
    { id: 't1', alias: '小周', title: '修复订单分页', projectId: 'p1', provider: 'claude', status: 'working', updatedAt: ago(2), activity: { text: 'Bash: npm run test -- orders', kind: 'execute' }, last: '正在跑测试，分页的边界条件已经改好，还剩退款列表。' },
    { id: 't2', alias: '小徐', title: '退款页面', projectId: 'p1', provider: 'codex', status: 'waiting', updatedAt: ago(5), unread: true, last: '要不要把旧的退款接口一起删掉？' },
    { id: 't3', alias: '小高', title: '研究负责人', projectId: 'p2', provider: 'claude', status: 'done', updatedAt: ago(40), team: { id: 'r1', role: 'lead' }, last: '三组检索设置的结果都出来了，BM25+重排最好，召回提升 12%。', host: 'gpu-01' },
    { id: 't4', alias: '小李', title: '数据清洗', projectId: 'p2', provider: 'antigravity', status: 'failed', updatedAt: ago(90), team: { id: 'r1', role: 'aspect' }, last: 'CUDA out of memory，batch size 需要调小。', host: 'gpu-01' },
    { id: 't5', alias: '小王', title: 'BM25 基线', projectId: 'p2', provider: 'codex', status: 'working', updatedAt: ago(3), activity: { text: 'Edit eval/bm25.py', kind: 'edit' }, team: { id: 'r1', role: 'experiment' }, last: '第 3 组参数跑到 60%。', host: 'gpu-01' },
    { id: 't6', alias: '小赵', title: '重排模型', projectId: 'p2', provider: 'claude', status: 'done', updatedAt: ago(120), team: { id: 'r1', role: 'experiment' }, last: '重排后 nDCG@10 从 0.41 到 0.47。', host: 'gpu-01' },
    { id: 't7', alias: '小钱', title: '向量检索', projectId: 'p2', provider: 'codex', status: 'idle', updatedAt: ago(300), team: { id: 'r1', role: 'experiment' }, host: 'gpu-01' },
    { id: 't8', alias: '小孙', title: '混合检索', projectId: 'p2', provider: 'claude', status: 'done', updatedAt: ago(200), team: { id: 'r1', role: 'experiment' }, last: '混合检索比单路高 3 个点。', host: 'gpu-01' },
    { id: 't9', alias: '小吴', title: '评测脚本', projectId: 'p2', provider: 'codex', status: 'done', updatedAt: ago(400), team: { id: 'r1', role: 'aspect' }, host: 'gpu-01' },
    { id: 't10', alias: '小郑', title: '负责人', projectId: 'p2', provider: 'claude', status: 'working', updatedAt: ago(1), team: { id: 'r2', role: 'lead' }, last: '在汇总两组压缩方法的结果。', host: 'gpu-01' },
    { id: 't11', alias: '小冯', title: '摘要压缩', projectId: 'p2', provider: 'codex', status: 'waiting', updatedAt: ago(8), team: { id: 'r2', role: 'aspect' }, last: '需要确认用哪个摘要模型。', host: 'gpu-01' },
    { id: 't12', alias: '小陈', title: 'KV 剪枝', projectId: 'p2', provider: 'claude', status: 'working', updatedAt: ago(4), team: { id: 'r2', role: 'aspect' }, last: '剪枝 30% 时困惑度上升 0.2。', host: 'gpu-01' },
    { id: 't13', alias: '小褚', title: '整理 README', projectId: 'p1', provider: 'claude', status: 'done', updatedAt: ago(600), last: 'README 已更新。' },
    { id: 't14', alias: '小卫', title: '升级依赖', projectId: 'p1', provider: 'codex', status: 'idle', updatedAt: ago(1400) },
  ],
  attention: [
    { id: 'a0', taskId: 't1', kind: 'approval', headline: 'Bash: npm run test -- --watch=false', details: 'npm run test -- --watch=false\nin ~/shop', options: [{ id: 'yes', label: '允许', kind: 'allow_once' }, { id: 'no', label: '拒绝', kind: 'reject_once' }], createdAt: ago(1) },
    { id: 'a1', taskId: 't2', kind: 'approval', headline: 'Run command: git push origin refunds', details: 'git push origin refunds\nin ~/shop', options: [{ id: 'yes', label: '允许', kind: 'allow_once' }, { id: 'no', label: '拒绝', kind: 'reject_once' }], createdAt: ago(5) },
    { id: 'a2', taskId: 't1', kind: 'question', headline: '分页用游标还是页码？', questions: [{ id: 'q', question: '分页用游标还是页码？', options: [{ id: 'c', label: '游标' }, { id: 'p', label: '页码' }] }], createdAt: ago(1) },
  ],
  providers: [
    { id: 'claude', name: 'claude' },
    { id: 'codex', name: 'codex' },
  ],
  machines: [
    { id: 'local', name: 'MacBook Pro', online: true, clis: [{ id: 'claude', name: 'Claude Code' }, { id: 'codex', name: 'Codex' }] },
    { id: 'gpu-01', name: 'gpu-01', online: true, clis: [{ id: 'claude', name: 'Claude Code' }, { id: 'codex', name: 'Codex' }, { id: 'antigravity', name: 'Antigravity' }] },
  ],
  coordinator: { taskId: 'c1', alias: '全局调度' },
};

export const demoChat: RemoteChatItem[] = [
  { id: 'm1', role: 'user', text: '订单列表翻到第 2 页会重复，帮我修一下', at: ago(30) },
  { id: 'm2', role: 'assistant', text: '找到原因了：`offset` 在过滤之后才计算。\n\n我会：\n1. 先排序再分页\n2. 补上边界测试', at: ago(28) },
  { id: 'n1', role: 'note', text: '来自 小徐：退款页面也用到了这个分页组件', at: ago(20) },
  { id: 'm4', role: 'assistant', text: '结果对比：\n\n| 方法 | nDCG@10 | 召回 |\n|---|---|---|\n| BM25 | 0.41 | 0.62 |\n| 重排 | **0.47** | 0.66 |\n\n损失函数是 $L = -\\sum_i y_i \\log p_i$，归一化为\n\n$$\\hat{x} = \\frac{x - \\mu}{\\sigma}$$\n\n- [x] 基线\n- [ ] ~~向量检索~~', at: ago(3) },
  { id: 'm5', role: 'user', text: '把日志贴一下，顺便看看 https://example.com/a/very/long/path/that/does/not/break/anywhere/at/all/because/it/has/no/spaces', at: ago(2) },
  { id: 'm6', role: 'assistant', text: '路径是 `/mnt/sdd2/lynie/projects/trace/.amw-worktrees/trace-task-5936c3d2/results/metrics_final_v2.csv`，误差项为 $\\mathcal{L}_{total} = \\lambda_1 \\mathcal{L}_{rank} + \\lambda_2 \\mathcal{L}_{contrastive} + \\lambda_3 \\lVert \\theta \\rVert_2^2 + \\lambda_4 \\mathrm{KL}(p \\Vert q)$。\n\n```\n2026-12-05 09:30:45 INFO  epoch=3 step=1200 loss=0.4123 lr=0.0003 grad_norm=1.2 throughput=1832 tok/s gpu_mem=38.2GB\n```', at: ago(2) },
  { id: 'm3', role: 'assistant', text: '分页的边界条件已经改好。分页用游标还是页码？', at: ago(2) },
];
