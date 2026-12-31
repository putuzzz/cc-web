// https://www.beijing.gov.cn/zhengce/zhengcefagui/202511/t20251104_4258873.html
// https://chinajob.mohrss.gov.cn/h5/c/2026-11-09/635850.shtml
const daysOff: Record<number, [number, number][]> = {
  2026: [
    [101, 103],
    [215, 223],
    [404, 406],
    [501, 505],
    [619, 621],
    [925, 927],
    [1001, 1007],
  ],
  2027: [
    [101, 103],
    [205, 213],
    [403, 405],
    [501, 505],
    [609, 609],
    [915, 915],
    [1001, 1007],
  ],
}

// DeepSeek's peak hours are weekdays 09–12 and 14–18 in China Standard Time.
export function deepSeekPeak(time: number) {
  const local = new Date(time + 8 * 3600000)
  const hour = local.getUTCHours()
  const day = local.getUTCDay()
  const date = (local.getUTCMonth() + 1) * 100 + local.getUTCDate()
  const holiday = daysOff[local.getUTCFullYear()]?.some(([start, end]) => date >= start && date <= end)
  return !holiday && day > 0 && day < 6 && ((hour >= 9 && hour < 12) || (hour >= 14 && hour < 18))
}
