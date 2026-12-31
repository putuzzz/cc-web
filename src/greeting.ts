const periods = [
  { until: 5, hello: '夜深了', prompt: '有什么新想法？' },
  { until: 9, hello: '早上好', prompt: '今天从哪开始？' },
  { until: 12, hello: '上午好', prompt: '今天想做什么？' },
  { until: 14, hello: '中午好', prompt: '想聊点什么？' },
  { until: 18, hello: '下午好', prompt: '有什么新点子？' },
  { until: 23, hello: '晚上好', prompt: '想写点什么？' },
]

export function homeGreeting(now: Date, lastActivity: number, nickname = '') {
  const hour = now.getHours()
  const period = periods.find(({ until }) => hour < until) ?? periods[0]
  const late = period === periods[0]
  const name = nickname.trim().replace(/\s+/g, ' ')
  const greeting = period.hello + '，' + (name ? name + (late ? '。' : '！') : '')
  const returning =
    lastActivity > 0 &&
    lastActivity <= now.getTime() &&
    new Date(lastActivity).toDateString() === now.toDateString()
  const day = now.getDay()
  let question = period.prompt
  if (returning) {
    question = ['接下来做什么？', '接下来想写什么？', '想试试新点子吗？'][now.getDate() % 3]
  } else if (now.getMonth() === 0 && now.getDate() === 1) {
    question = '新年想做点什么？'
  } else if (!late) {
    if (day === 0 || day === 6) question = '周末想试点什么？'
    else if (day === 1 && hour < 12) question = '这周从哪开始？'
    else if (day === 5 && hour >= 14) question = '这周想怎么收尾？'
  }
  return { greeting, question, named: !!name }
}
