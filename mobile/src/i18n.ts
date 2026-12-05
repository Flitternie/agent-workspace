// The phone page's words, in the phone's language (Chinese or English).
const zh: Record<string, string> = {
  'Waiting on you': '等你处理',
  'Your computer is offline. Agents on {hosts} still answer.': '电脑不在线，{hosts} 上的 agent 仍可操作。',
  all: '全部',
  'Show {n} more': '显示其余 {n} 个',
  'Show the team’s other {n} agents': '显示团队其他 {n} 个 agent',
  'None right now.': '目前没有。',
  Agents: 'Agent',
  'need you': '等你',
  'No agents yet.': '还没有 agent。',
  Approval: '授权',
  Question: '提问',
  Reply: '回复',
  'New reply': '有新回复',
  'This agent is not here any more.': '这个 agent 已经不在了。',
  'New agent': '新建 agent',
  Project: '项目',
  Start: '开始',
  'The Coordinator decides who does it: a new agent, or one already at work.': '由协调者决定交给谁：新建一个 agent，或交给已在工作的 agent。',
  'A new agent starts on it in the project you pick.': '在你选的项目里新建一个 agent 来做。',
  'Tip: add this page to your Home Screen to get notifications.': '提示：把这个页面加到主屏幕后，才能收到通知。',
  'Unpair this phone?': '要取消这部手机的配对吗？',
  'Connect to your computer': '连接你的电脑',
  'Check on your agents, answer what waits on you, and start new tasks.': '随时查看 agent 的进度，处理等你决定的事，发起新任务。',
  'Add this page to your Home Screen': '先把这个页面加到主屏幕',
  Share: '分享',
  'Add to Home Screen': '添加到主屏幕',
  ', then open it from there.': '，再从主屏幕打开。',
  'On your computer: Settings › Remote machines › Phone access › Pair a phone.': '在电脑上打开 设置 › 远程机器 › 手机访问 › 配对手机。',
  'Scan the QR code it shows.': '扫描电脑上显示的二维码。',
  'Scan QR code': '扫码配对',
  'Paste the pairing link': '粘贴配对链接',
  Pair: '配对',
  'Paste a pairing link instead': '改为粘贴配对链接',
  'That is not a pairing link.': '这不是配对链接。',
  'The camera is not available. Allow it in Settings, or paste the link instead.': '无法使用相机。请在设置里允许访问相机，或改为粘贴链接。',
  'Point the camera at the QR code on your computer.': '把相机对准电脑上的二维码。',
  Cancel: '取消',
  'Nothing waits on you.': '没有需要你处理的事。',
  Progress: '进度',
  'New task': '新任务',
  'What should be done?': '要做什么？',
  'To the Coordinator': '交给协调者',
  'A new agent in': '新建 agent，项目：',
  'on': 'CLI：',
  Send: '发送',
  Stop: '停止',
  Back: '返回',
  'Message {alias}…': '给 {alias} 发消息…',
  working: '工作中',
  waiting: '等你',
  done: '完成',
  failed: '出错',
  idle: '空闲',
  'Connecting…': '正在连接…',
  'Your computer is offline.': '电脑不在线。',
  'Last updated {time}': '最后更新于 {time}',
  'Not connected. Retrying…': '连接已断开，正在重试…',
  'This phone was removed on your computer.': '这部手机已在电脑上被移除。',
  'Pair this phone': '配对这部手机',
  'On your computer, open Settings › Remote access and scan the QR code with this phone.': '在电脑上打开 设置 › 远程访问，用这部手机扫描二维码。',
  'Pairing…': '正在配对…',
  'Turn on notifications': '开启通知',
  'Notifications are on.': '通知已开启。',
  'Add this page to your Home Screen first, then turn notifications on from there.': '请先把这个页面加到主屏幕，再从主屏幕打开并开启通知。',
  'Notifications were not allowed.': '没有获得通知权限。',
  '{alias} is working…': '{alias} 正在工作…',
  Lead: '负责人',
  Coordinator: '协调者',
  'Other agents': '其他 agent',
  Answer: '回答',
  'Sent.': '已发送。',
  'No conversation yet.': '还没有对话。',
  Unpair: '取消配对',
};

const isZh = (navigator.language || '').toLowerCase().startsWith('zh');

export function t(text: string, vars?: Record<string, string | number>): string {
  const s = (isZh && zh[text]) || text;
  return vars ? s.replace(/\{(\w+)\}/g, (m, k: string) => (k in vars ? String(vars[k]) : m)) : s;
}

export function timeAgo(iso: string | number): string {
  const s = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000);
  if (s < 60) return isZh ? '刚刚' : 'just now';
  if (s < 3600) return isZh ? `${Math.floor(s / 60)} 分钟前` : `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return isZh ? `${Math.floor(s / 3600)} 小时前` : `${Math.floor(s / 3600)} h ago`;
  return isZh ? `${Math.floor(s / 86400)} 天前` : `${Math.floor(s / 86400)} d ago`;
}
