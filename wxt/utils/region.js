// region.js — 从供应商地址文本识别所属省份 / 城市（用于工厂地图）
// 名称与 wxt/utils/china-map.json 中的省级名称保持一致
// 城市坐标数据来自阿里 DataV.GeoAtlas 行政区划（china-cities.json）：地级市 + 县级市 + 省级中心点

import cityGeo from './china-cities.json'

export const PROVINCES = [
  { name: '北京市', short: ['北京'] },
  { name: '天津市', short: ['天津'] },
  { name: '河北省', short: ['河北'] },
  { name: '山西省', short: ['山西'] },
  { name: '内蒙古自治区', short: ['内蒙古'] },
  { name: '辽宁省', short: ['辽宁'] },
  { name: '吉林省', short: ['吉林'] },
  { name: '黑龙江省', short: ['黑龙江'] },
  { name: '上海市', short: ['上海'] },
  { name: '江苏省', short: ['江苏'] },
  { name: '浙江省', short: ['浙江'] },
  { name: '安徽省', short: ['安徽'] },
  { name: '福建省', short: ['福建'] },
  { name: '江西省', short: ['江西'] },
  { name: '山东省', short: ['山东'] },
  { name: '河南省', short: ['河南'] },
  { name: '湖北省', short: ['湖北'] },
  { name: '湖南省', short: ['湖南'] },
  { name: '广东省', short: ['广东'] },
  { name: '广西壮族自治区', short: ['广西'] },
  { name: '海南省', short: ['海南'] },
  { name: '重庆市', short: ['重庆'] },
  { name: '四川省', short: ['四川'] },
  { name: '贵州省', short: ['贵州'] },
  { name: '云南省', short: ['云南'] },
  { name: '西藏自治区', short: ['西藏'] },
  { name: '陕西省', short: ['陕西'] },
  { name: '甘肃省', short: ['甘肃'] },
  { name: '青海省', short: ['青海'] },
  { name: '宁夏回族自治区', short: ['宁夏'] },
  { name: '新疆维吾尔自治区', short: ['新疆'] },
  { name: '台湾省', short: ['台湾'] },
  { name: '香港特别行政区', short: ['香港'] },
  { name: '澳门特别行政区', short: ['澳门'] },
]

export const PROVINCE_NAMES = PROVINCES.map(p => p.name)

// 常见地级市 / 产业带城市 → 省份（地址里没写省名时兜底识别）
const CITY_TO_PROVINCE = {
  // 广东
  广州: '广东省', 深圳: '广东省', 东莞: '广东省', 佛山: '广东省', 中山: '广东省', 珠海: '广东省',
  惠州: '广东省', 汕头: '广东省', 揭阳: '广东省', 潮州: '广东省', 汕尾: '广东省', 湛江: '广东省',
  茂名: '广东省', 肇庆: '广东省', 江门: '广东省', 阳江: '广东省', 清远: '广东省', 韶关: '广东省',
  河源: '广东省', 梅州: '广东省', 云浮: '广东省',
  // 浙江
  杭州: '浙江省', 宁波: '浙江省', 温州: '浙江省', 金华: '浙江省', 义乌: '浙江省', 台州: '浙江省',
  绍兴: '浙江省', 嘉兴: '浙江省', 湖州: '浙江省', 丽水: '浙江省', 衢州: '浙江省', 舟山: '浙江省',
  永康: '浙江省', 东阳: '浙江省', 浦江: '浙江省',
  // 江苏
  南京: '江苏省', 苏州: '江苏省', 无锡: '江苏省', 常州: '江苏省', 南通: '江苏省', 徐州: '江苏省',
  扬州: '江苏省', 泰州: '江苏省', 镇江: '江苏省', 盐城: '江苏省', 淮安: '江苏省', 连云港: '江苏省',
  宿迁: '江苏省', 昆山: '江苏省', 常熟: '江苏省', 张家港: '江苏省', 太仓: '江苏省', 江阴: '江苏省', 宜兴: '江苏省',
  // 山东
  济南: '山东省', 青岛: '山东省', 烟台: '山东省', 潍坊: '山东省', 临沂: '山东省', 淄博: '山东省',
  济宁: '山东省', 泰安: '山东省', 威海: '山东省', 日照: '山东省', 德州: '山东省', 聊城: '山东省',
  菏泽: '山东省', 滨州: '山东省', 东营: '山东省', 枣庄: '山东省',
  // 福建
  福州: '福建省', 厦门: '福建省', 泉州: '福建省', 漳州: '福建省', 莆田: '福建省', 宁德: '福建省',
  三明: '福建省', 南平: '福建省', 龙岩: '福建省', 晋江: '福建省', 石狮: '福建省', 南安: '福建省',
  // 河北
  石家庄: '河北省', 唐山: '河北省', 保定: '河北省', 廊坊: '河北省', 沧州: '河北省', 邯郸: '河北省',
  邢台: '河北省', 衡水: '河北省', 秦皇岛: '河北省', 张家口: '河北省', 承德: '河北省',
  // 河南
  郑州: '河南省', 洛阳: '河南省', 开封: '河南省', 南阳: '河南省', 新乡: '河南省', 安阳: '河南省',
  许昌: '河南省', 周口: '河南省', 商丘: '河南省', 驻马店: '河南省', 信阳: '河南省', 平顶山: '河南省',
  焦作: '河南省', 濮阳: '河南省', 漯河: '河南省', 三门峡: '河南省', 鹤壁: '河南省', 济源: '河南省',
  // 湖北
  武汉: '湖北省', 宜昌: '湖北省', 襄阳: '湖北省', 荆州: '湖北省', 黄冈: '湖北省', 孝感: '湖北省',
  十堰: '湖北省', 荆门: '湖北省', 黄石: '湖北省', 咸宁: '湖北省', 随州: '湖北省', 鄂州: '湖北省',
  仙桃: '湖北省', 天门: '湖北省', 潜江: '湖北省',
  // 湖南
  长沙: '湖南省', 株洲: '湖南省', 湘潭: '湖南省', 衡阳: '湖南省', 岳阳: '湖南省', 常德: '湖南省',
  邵阳: '湖南省', 益阳: '湖南省', 郴州: '湖南省', 永州: '湖南省', 怀化: '湖南省', 娄底: '湖南省',
  张家界: '湖南省',
  // 安徽
  合肥: '安徽省', 芜湖: '安徽省', 蚌埠: '安徽省', 阜阳: '安徽省', 安庆: '安徽省', 马鞍山: '安徽省',
  滁州: '安徽省', 宿州: '安徽省', 六安: '安徽省', 亳州: '安徽省', 淮南: '安徽省', 淮北: '安徽省',
  铜陵: '安徽省', 宣城: '安徽省', 池州: '安徽省', 黄山: '安徽省',
  // 江西
  南昌: '江西省', 赣州: '江西省', 九江: '江西省', 上饶: '江西省', 宜春: '江西省', 吉安: '江西省',
  抚州: '江西省', 景德镇: '江西省', 萍乡: '江西省', 新余: '江西省', 鹰潭: '江西省',
  // 四川
  成都: '四川省', 绵阳: '四川省', 德阳: '四川省', 南充: '四川省', 宜宾: '四川省', 泸州: '四川省',
  达州: '四川省', 乐山: '四川省', 自贡: '四川省', 内江: '四川省', 遂宁: '四川省', 眉山: '四川省',
  广安: '四川省', 资阳: '四川省', 巴中: '四川省', 雅安: '四川省', 攀枝花: '四川省', 广元: '四川省',
  // 辽宁
  沈阳: '辽宁省', 大连: '辽宁省', 鞍山: '辽宁省', 抚顺: '辽宁省', 锦州: '辽宁省', 营口: '辽宁省',
  盘锦: '辽宁省', 辽阳: '辽宁省', 葫芦岛: '辽宁省', 丹东: '辽宁省', 本溪: '辽宁省', 铁岭: '辽宁省',
  朝阳: '辽宁省', 阜新: '辽宁省',
  // 吉林 / 黑龙江
  长春: '吉林省', 四平: '吉林省', 通化: '吉林省', 松原: '吉林省', 延边: '吉林省',
  哈尔滨: '黑龙江省', 齐齐哈尔: '黑龙江省', 牡丹江: '黑龙江省', 大庆: '黑龙江省', 佳木斯: '黑龙江省', 绥化: '黑龙江省',
  // 山西 / 陕西
  太原: '山西省', 大同: '山西省', 运城: '山西省', 临汾: '山西省', 长治: '山西省', 晋城: '山西省',
  晋中: '山西省', 忻州: '山西省', 吕梁: '山西省', 阳泉: '山西省', 朔州: '山西省',
  西安: '陕西省', 咸阳: '陕西省', 宝鸡: '陕西省', 渭南: '陕西省', 汉中: '陕西省', 榆林: '陕西省',
  延安: '陕西省', 安康: '陕西省', 商洛: '陕西省', 铜川: '陕西省',
  // 广西 / 云南 / 贵州
  南宁: '广西壮族自治区', 柳州: '广西壮族自治区', 桂林: '广西壮族自治区', 玉林: '广西壮族自治区',
  梧州: '广西壮族自治区', 北海: '广西壮族自治区', 钦州: '广西壮族自治区', 贵港: '广西壮族自治区',
  防城港: '广西壮族自治区', 百色: '广西壮族自治区', 河池: '广西壮族自治区', 来宾: '广西壮族自治区',
  崇左: '广西壮族自治区', 贺州: '广西壮族自治区',
  昆明: '云南省', 曲靖: '云南省', 玉溪: '云南省', 大理: '云南省', 红河: '云南省', 丽江: '云南省',
  保山: '云南省', 楚雄: '云南省', 普洱: '云南省', 文山: '云南省',
  贵阳: '贵州省', 遵义: '贵州省', 六盘水: '贵州省', 安顺: '贵州省', 毕节: '贵州省', 铜仁: '贵州省',
  // 西北 / 海南 / 内蒙古 / 西藏
  兰州: '甘肃省', 天水: '甘肃省', 酒泉: '甘肃省', 嘉峪关: '甘肃省', 白银: '甘肃省', 庆阳: '甘肃省',
  平凉: '甘肃省', 定西: '甘肃省', 陇南: '甘肃省', 武威: '甘肃省', 张掖: '甘肃省',
  西宁: '青海省', 海东: '青海省',
  银川: '宁夏回族自治区', 石嘴山: '宁夏回族自治区', 吴忠: '宁夏回族自治区', 中卫: '宁夏回族自治区', 固原: '宁夏回族自治区',
  乌鲁木齐: '新疆维吾尔自治区', 昌吉: '新疆维吾尔自治区', 喀什: '新疆维吾尔自治区', 伊犁: '新疆维吾尔自治区',
  阿克苏: '新疆维吾尔自治区', 库尔勒: '新疆维吾尔自治区', 石河子: '新疆维吾尔自治区',
  拉萨: '西藏自治区', 日喀则: '西藏自治区', 林芝: '西藏自治区',
  海口: '海南省', 三亚: '海南省', 儋州: '海南省',
  呼和浩特: '内蒙古自治区', 包头: '内蒙古自治区', 鄂尔多斯: '内蒙古自治区', 赤峰: '内蒙古自治区',
  通辽: '内蒙古自治区', 呼伦贝尔: '内蒙古自治区', 乌兰察布: '内蒙古自治区', 巴彦淖尔: '内蒙古自治区', 乌海: '内蒙古自治区',
}

const CITY_NAMES = Object.keys(CITY_TO_PROVINCE)

// 官方省级名称（含全称）按长度降序，避免短名抢先匹配
const FULL_NAMES = PROVINCES.map(p => p.name).sort((a, b) => b.length - a.length)

export function normalizeProvince(address) {
  const s = String(address || '').trim()
  if (!s) return ''

  // 1. 直接包含官方省级全称（广东省 / 内蒙古自治区 / 北京市…）
  for (const name of FULL_NAMES) {
    if (s.includes(name)) return name
  }
  // 2. 地址里出现「XX市」的常见城市（广州北京路这类路名不会误伤，因为这里要求带「市」）
  for (const city of CITY_NAMES) {
    if (s.includes(city + '市')) return CITY_TO_PROVINCE[city]
  }
  // 3. 省级简称（广东 / 浙江 / 广西 / 内蒙古…）
  for (const p of PROVINCES) {
    if (p.short.some(a => s.includes(a))) return p.name
  }
  // 4. 地址开头就是城市名（如「阳江 江城…」「义乌国际商贸城…」）
  for (const city of CITY_NAMES) {
    if (s.startsWith(city)) return CITY_TO_PROVINCE[city]
  }
  return ''
}

// 城市索引：地级市 + 县级市（如 金华市、义乌市）
const CITY_ENTRIES = []
for (const [name, v] of Object.entries(cityGeo.cities || {})) {
  CITY_ENTRIES.push({ name, province: v[0], lng: v[1], lat: v[2], level: 'city', parentCity: '' })
}
for (const [name, v] of Object.entries(cityGeo.counties || {})) {
  CITY_ENTRIES.push({ name, province: v[0], lng: v[2], lat: v[3], level: 'county', parentCity: v[1] })
}

// 省级中心点（仅识别到省、没有城市时兜底用）
export const PROVINCE_CENTERS = cityGeo.provinces || {}

// 「我的位置」城市下拉选项：地级市 + 县级市
export const CITY_OPTIONS = (() => {
  const list = []
  const seen = new Set()
  for (const e of CITY_ENTRIES) {
    if (!/市$/.test(e.name)) continue
    const key = `${e.province}|${e.name}`
    if (seen.has(key)) continue
    seen.add(key)
    list.push({
      key,
      name: e.name,
      province: e.province,
      parentCity: e.parentCity,
      lng: e.lng,
      lat: e.lat,
      label: e.province && e.province !== e.name ? `${e.province} · ${e.name}` : e.name,
    })
  }
  const order = new Map(PROVINCES.map((p, i) => [p.name, i]))
  list.sort((a, b) => (order.get(a.province) ?? 99) - (order.get(b.province) ?? 99) || a.name.localeCompare(b.name, 'zh-CN'))
  return list
})()

function cityRank(level) { return level === 'county' ? 2 : 1 }

// 从地址里识别城市（优先更精确的县级市；同级取先出现的；再兜底「省 + 城市简称」）
export function resolveCity(address) {
  const s = String(address || '').trim()
  if (!s) return null

  let hit = null
  for (const e of CITY_ENTRIES) {
    if (!/市$/.test(e.name)) continue
    const idx = s.indexOf(e.name)
    if (idx < 0) continue
    if (!hit) { hit = { ...e, idx }; continue }
    const r = cityRank(e.level), hr = cityRank(hit.level)
    if (r > hr || (r === hr && idx < hit.idx)) hit = { ...e, idx }
  }
  if (hit) {
    return {
      city: hit.name,
      province: hit.province,
      parentCity: hit.parentCity,
      lng: hit.lng,
      lat: hit.lat,
      level: hit.level,
    }
  }

  // 兜底：去掉开头的省份名/简称后，看是否以某个城市简称开头（如「浙江金华…」「义乌国际商贸城…」）
  let rest = s
  for (const p of PROVINCES) {
    if (rest.startsWith(p.name)) { rest = rest.slice(p.name.length); break }
    if (rest.startsWith(p.short[0])) { rest = rest.slice(p.short[0].length); break }
  }
  rest = rest.replace(/^[\s,，·、-]+/, '')
  for (const e of CITY_ENTRIES) {
    if (!/市$/.test(e.name)) continue
    const short = e.name.slice(0, -1)
    if (short.length >= 2 && rest.startsWith(short)) {
      return {
        city: e.name,
        province: e.province,
        parentCity: e.parentCity,
        lng: e.lng,
        lat: e.lat,
        level: e.level,
      }
    }
  }
  return null
}

// 区县索引：[省, 所属市, 区县名, lng, lat]（直辖市为 [直辖市, 直辖市, 区名, …]）
const DISTRICT_ENTRIES = (cityGeo.districts || []).map(([province, city, name, lng, lat]) => ({
  province, city, name, lng, lat,
}))

function resolveDistrict(s, cityInfo) {
  const candidates = DISTRICT_ENTRIES.filter(e => s.includes(e.name))
  if (!candidates.length) return null
  if (cityInfo) {
    const sameCity = candidates.filter(e => e.province === cityInfo.province && (e.city === cityInfo.city || e.name === cityInfo.city))
    const ordered = [
      ...sameCity.filter(e => e.city === cityInfo.city),
      ...sameCity.filter(e => e.name === cityInfo.city),
    ]
    if (ordered.length) return ordered[0]
    if (sameCity.length) return sameCity[0]
  }
  const prov = normalizeProvince(s)
  if (prov) {
    const inProv = candidates.filter(e => e.province === prov)
    if (inProv.length) return inProv[0]
  }
  if (candidates.length === 1) return candidates[0]
  return null
}

// 详细地址解析：识别到区县（有区县坐标则用区县中心，否则退回城市中心）；无城市则返回 null
export function resolveDetailed(address) {
  const addr = String(address || '').trim()
  if (!addr) return null
  const cityInfo = resolveCity(addr)
  const district = resolveDistrict(addr, cityInfo)
  const province = normalizeProvince(addr) || cityInfo?.province || district?.province || ''
  if (!cityInfo && !district) return null
  const baseCity = cityInfo || {
    city: district.city,
    province: district.province,
    parentCity: '',
    lng: district.lng,
    lat: district.lat,
    level: 'city',
  }
  const districtName = district && district.name !== baseCity.city ? district.name : ''
  const lng = district ? district.lng : baseCity.lng
  const lat = district ? district.lat : baseCity.lat
  return {
    province,
    city: baseCity.city,
    parentCity: baseCity.parentCity || '',
    district: districtName,
    lng,
    lat,
    precision: districtName ? 'district' : 'city',
  }
}

// 供应商地区解析：优先详细地址（已含工商注册地址）→ 简略地址（商品详情页所在省市）
// detailed 仅来自详细地址（address），用于地图上的精准标注；只有详细地址的供应商才会被标注到地图
export function resolveRegion(address, briefAddress) {
  const addr = String(address || '').trim()
  const brief = String(briefAddress || '').trim()
  const byAddr = resolveCity(addr)
  const byBrief = resolveCity(brief)
  const city = byAddr || byBrief
  const province = normalizeProvince(addr) || byAddr?.province || normalizeProvince(brief) || byBrief?.province || ''
  const source = (byAddr || normalizeProvince(addr)) ? 'detail' : ((byBrief || normalizeProvince(brief)) ? 'brief' : '')
  const detailed = resolveDetailed(addr)
  return {
    province,
    city: city?.city || '',
    parentCity: city?.parentCity || '',
    lng: detailed?.lng ?? city?.lng ?? null,
    lat: detailed?.lat ?? city?.lat ?? null,
    level: city?.level || '',
    district: detailed?.district || '',
    precision: detailed?.precision || '',
    detailed,
    source,
  }
}
