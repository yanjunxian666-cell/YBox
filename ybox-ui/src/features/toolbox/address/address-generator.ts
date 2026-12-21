export const addressCountries = ["US", "CN", "JP", "UK", "CA", "AU", "DE", "FR", "IT", "ES", "KR", "SG", "BR"] as const;
export type AddressCountry = (typeof addressCountries)[number];
export type Gender = "Male" | "Female";

export interface NameEntry {
  fullName: string;
  chineseName: string;
}

export interface CityEntry {
  city: string;
  region: string;
  regionFull: string;
  postal: string;
  areaCode: string;
}

interface CountryData {
  label: string;
  formatHint: string;
  regionLabel: string;
  regionFullLabel: string;
  maleNames: NameEntry[];
  femaleNames: NameEntry[];
  titles: Record<Gender, string[]>;
  hairColors: string[];
  eyeColors: string[];
  occupations: string[];
  streetNames: string[];
  streetSuffixes?: string[];
  streetStyle: "western" | "china" | "japan" | "germany" | "france" | "italy" | "spain" | "korea" | "brazil";
  cities: CityEntry[];
  phoneStyle: "us" | "uk" | "cn" | "jp" | "ca" | "au" | "de" | "fr" | "it" | "es" | "kr" | "sg" | "br";
  birthdayStyle: "us" | "iso" | "au";
  emailDomains: string[];
}

const westernHair = ["Blond", "Brown", "Black", "Red", "Gray", "Auburn"];
const westernEyeColors = ["Blue", "Brown", "Green", "Hazel", "Gray"];
const westernOccupations = ["Software Engineer", "Teacher", "Accountant", "Graphic Designer", "Nurse", "Project Manager", "Data Analyst", "Marketing Specialist"];

const countryEnglishNames: Record<AddressCountry, string> = {
  US: "United States",
  CN: "China",
  JP: "Japan",
  UK: "United Kingdom",
  CA: "Canada",
  AU: "Australia",
  DE: "Germany",
  FR: "France",
  IT: "Italy",
  ES: "Spain",
  KR: "South Korea",
  SG: "Singapore",
  BR: "Brazil",
};

const cityTimezones: Record<string, string> = {
  "US:Denver": "America/Denver (UTC-7)",
  "US:New York": "America/New_York (UTC-5)",
  "US:Los Angeles": "America/Los_Angeles (UTC-8)",
  "US:Chicago": "America/Chicago (UTC-6)",
  "US:Houston": "America/Chicago (UTC-6)",
  "US:Seattle": "America/Los_Angeles (UTC-8)",
  "US:Miami": "America/New_York (UTC-5)",
  "US:Boston": "America/New_York (UTC-5)",
  "US:Phoenix": "America/Phoenix (UTC-7)",
  "US:Portland": "America/Los_Angeles (UTC-8)",
  "CA:Toronto": "America/Toronto (UTC-5)",
  "CA:Vancouver": "America/Vancouver (UTC-8)",
  "CA:Montreal": "America/Toronto (UTC-5)",
  "CA:Calgary": "America/Edmonton (UTC-7)",
  "CA:Ottawa": "America/Toronto (UTC-5)",
  "CA:Edmonton": "America/Edmonton (UTC-7)",
  "AU:Sydney": "Australia/Sydney (UTC+10)",
  "AU:Melbourne": "Australia/Melbourne (UTC+10)",
  "AU:Brisbane": "Australia/Brisbane (UTC+10)",
  "AU:Perth": "Australia/Perth (UTC+8)",
  "AU:Adelaide": "Australia/Adelaide (UTC+9:30)",
  "AU:Canberra": "Australia/Sydney (UTC+10)",
};

const defaultTimezones: Record<AddressCountry, string> = {
  US: "America/New_York (UTC-5)",
  CN: "Asia/Shanghai (UTC+8)",
  JP: "Asia/Tokyo (UTC+9)",
  UK: "Europe/London (UTC+0)",
  CA: "America/Toronto (UTC-5)",
  AU: "Australia/Sydney (UTC+10)",
  DE: "Europe/Berlin (UTC+1)",
  FR: "Europe/Paris (UTC+1)",
  IT: "Europe/Rome (UTC+1)",
  ES: "Europe/Madrid (UTC+1)",
  KR: "Asia/Seoul (UTC+9)",
  SG: "Asia/Singapore (UTC+8)",
  BR: "America/Sao_Paulo (UTC-3)",
};

const zodiacNames = ["摩羯座", "水瓶座", "双鱼座", "白羊座", "金牛座", "双子座", "巨蟹座", "狮子座", "处女座", "天秤座", "天蝎座", "射手座"];
const zodiacCutoffs = [20, 19, 21, 20, 21, 22, 23, 23, 23, 24, 23, 22];

export const addressData: Record<AddressCountry, CountryData> = {
  US: {
    label: "美国",
    formatHint: "街道：门牌号 + 街道名 + 街道类型；州：两位缩写与州全称；邮编：5 位数字；电话：3-3-4；生日：月/日/年。",
    regionLabel: "州",
    regionFullLabel: "州全称",
    maleNames: [
      { fullName: "James Smith", chineseName: "詹姆斯·史密斯" },
      { fullName: "John Johnson", chineseName: "约翰·约翰逊" },
      { fullName: "Michael Williams", chineseName: "迈克尔·威廉姆斯" },
      { fullName: "Robert Brown", chineseName: "罗伯特·布朗" },
      { fullName: "David Jones", chineseName: "大卫·琼斯" },
      { fullName: "Daniel Miller", chineseName: "丹尼尔·米勒" },
      { fullName: "Ethan Davis", chineseName: "伊森·戴维斯" },
      { fullName: "Noah Wilson", chineseName: "诺亚·威尔逊" },
    ],
    femaleNames: [
      { fullName: "Mary Smith", chineseName: "玛丽·史密斯" },
      { fullName: "Jennifer Johnson", chineseName: "詹妮弗·约翰逊" },
      { fullName: "Linda Williams", chineseName: "琳达·威廉姆斯" },
      { fullName: "Elizabeth Brown", chineseName: "伊丽莎白·布朗" },
      { fullName: "Emily Jones", chineseName: "艾米丽·琼斯" },
      { fullName: "Olivia Miller", chineseName: "奥利维亚·米勒" },
      { fullName: "Sophia Davis", chineseName: "索菲亚·戴维斯" },
      { fullName: "Emma Wilson", chineseName: "艾玛·威尔逊" },
    ],
    titles: { Male: ["Mr."], Female: ["Ms.", "Mrs.", "Miss"] },
    hairColors: westernHair,
    eyeColors: westernEyeColors,
    occupations: westernOccupations,
    streetNames: ["Sampson", "Maple", "Oak", "Cedar", "Pine", "Washington", "Lincoln", "Park", "Lake", "Hill", "Sunset", "Franklin"],
    streetSuffixes: ["Street", "Avenue", "Road", "Boulevard", "Drive", "Lane", "Court", "Way"],
    streetStyle: "western",
    cities: [
      { city: "Denver", region: "CO", regionFull: "Colorado", postal: "80216", areaCode: "720" },
      { city: "New York", region: "NY", regionFull: "New York", postal: "10001", areaCode: "212" },
      { city: "Los Angeles", region: "CA", regionFull: "California", postal: "90001", areaCode: "213" },
      { city: "Chicago", region: "IL", regionFull: "Illinois", postal: "60601", areaCode: "312" },
      { city: "Houston", region: "TX", regionFull: "Texas", postal: "77001", areaCode: "713" },
      { city: "Seattle", region: "WA", regionFull: "Washington", postal: "98101", areaCode: "206" },
      { city: "Miami", region: "FL", regionFull: "Florida", postal: "33101", areaCode: "305" },
      { city: "Boston", region: "MA", regionFull: "Massachusetts", postal: "02108", areaCode: "617" },
      { city: "Phoenix", region: "AZ", regionFull: "Arizona", postal: "85001", areaCode: "602" },
      { city: "Portland", region: "OR", regionFull: "Oregon", postal: "97201", areaCode: "503" },
    ],
    phoneStyle: "us",
    birthdayStyle: "us",
    emailDomains: ["iubridge.com", "mailinator.com", "temp-mail.org"],
  },
  CN: {
    label: "中国",
    formatHint: "街道：路名 + 门牌号；省与省份全称；邮编：6 位数字；电话：11 位手机号（3-4-4）；生日：年-月-日。",
    regionLabel: "省",
    regionFullLabel: "省份全称",
    maleNames: [
      { fullName: "Zhang Wei", chineseName: "张伟" },
      { fullName: "Wang Qiang", chineseName: "王强" },
      { fullName: "Li Jun", chineseName: "李军" },
      { fullName: "Liu Yang", chineseName: "刘洋" },
      { fullName: "Chen Jie", chineseName: "陈杰" },
      { fullName: "Yang Lei", chineseName: "杨磊" },
      { fullName: "Huang Tao", chineseName: "黄涛" },
      { fullName: "Zhao Ming", chineseName: "赵明" },
    ],
    femaleNames: [
      { fullName: "Li Na", chineseName: "李娜" },
      { fullName: "Wang Fang", chineseName: "王芳" },
      { fullName: "Zhang Min", chineseName: "张敏" },
      { fullName: "Liu Jing", chineseName: "刘静" },
      { fullName: "Chen Yan", chineseName: "陈燕" },
      { fullName: "Yang Li", chineseName: "杨丽" },
      { fullName: "Zhao Ting", chineseName: "赵婷" },
      { fullName: "Zhou Ying", chineseName: "周颖" },
    ],
    titles: { Male: ["先生"], Female: ["女士"] },
    hairColors: ["黑色", "棕色", "深棕色", "灰白"],
    eyeColors: ["深棕", "黑色", "棕色", "琥珀色"],
    occupations: ["软件工程师", "教师", "会计", "设计师", "护士", "项目经理", "数据分析师", "市场专员"],
    streetNames: ["人民路", "建设路", "中山路", "解放路", "和平路", "文化路", "长江路", "南京路", "北京路", "学府路"],
    streetStyle: "china",
    cities: [
      { city: "北京", region: "北京", regionFull: "北京市", postal: "100000", areaCode: "010" },
      { city: "上海", region: "上海", regionFull: "上海市", postal: "200000", areaCode: "021" },
      { city: "广州", region: "广东", regionFull: "广东省", postal: "510000", areaCode: "020" },
      { city: "深圳", region: "广东", regionFull: "广东省", postal: "518000", areaCode: "0755" },
      { city: "杭州", region: "浙江", regionFull: "浙江省", postal: "310000", areaCode: "0571" },
      { city: "成都", region: "四川", regionFull: "四川省", postal: "610000", areaCode: "028" },
      { city: "武汉", region: "湖北", regionFull: "湖北省", postal: "430000", areaCode: "027" },
      { city: "南京", region: "江苏", regionFull: "江苏省", postal: "210000", areaCode: "025" },
      { city: "西安", region: "陕西", regionFull: "陕西省", postal: "710000", areaCode: "029" },
      { city: "重庆", region: "重庆", regionFull: "重庆市", postal: "400000", areaCode: "023" },
    ],
    phoneStyle: "cn",
    birthdayStyle: "iso",
    emailDomains: ["iubridge.com", "mailinator.com", "temp-mail.org"],
  },
  JP: {
    label: "日本",
    formatHint: "街道：町名 + 丁目-番-号；都道府县与全称；邮编：3-4 位；电话：区号-4-4；生日：年-月-日。",
    regionLabel: "都道府县",
    regionFullLabel: "都道府县全称",
    maleNames: [
      { fullName: "Haruto Sato", chineseName: "佐藤阳翔" },
      { fullName: "Ren Suzuki", chineseName: "铃木莲" },
      { fullName: "Yuto Takahashi", chineseName: "高桥悠人" },
      { fullName: "Sota Tanaka", chineseName: "田中苍太" },
      { fullName: "Riku Watanabe", chineseName: "渡边陆" },
      { fullName: "Kaito Ito", chineseName: "伊藤海斗" },
      { fullName: "Daiki Yamamoto", chineseName: "山本大辉" },
      { fullName: "Takumi Nakamura", chineseName: "中村拓海" },
    ],
    femaleNames: [
      { fullName: "Yui Sato", chineseName: "佐藤结衣" },
      { fullName: "Sakura Suzuki", chineseName: "铃木樱" },
      { fullName: "Hina Takahashi", chineseName: "高桥阳菜" },
      { fullName: "Mio Tanaka", chineseName: "田中澪" },
      { fullName: "Rin Watanabe", chineseName: "渡边凛" },
      { fullName: "Yuna Ito", chineseName: "伊藤优奈" },
      { fullName: "Aoi Yamamoto", chineseName: "山本葵" },
      { fullName: "Mei Nakamura", chineseName: "中村芽依" },
    ],
    titles: { Male: ["様"], Female: ["様"] },
    hairColors: ["黒", "茶色", "濃茶", "白髪"],
    eyeColors: ["黒", "茶色", "焦げ茶"],
    occupations: ["ソフトウェアエンジニア", "教師", "会計士", "デザイナー", "看護師", "プロジェクトマネージャー", "データアナリスト"],
    streetNames: ["神南", "道玄坂", "宇田川町", "銀座", "丸の内", "心斎橋", "難波", "栄", "中央", "本町"],
    streetStyle: "japan",
    cities: [
      { city: "東京", region: "東京", regionFull: "東京都", postal: "100-0001", areaCode: "03" },
      { city: "大阪", region: "大阪", regionFull: "大阪府", postal: "530-0001", areaCode: "06" },
      { city: "名古屋", region: "愛知", regionFull: "愛知県", postal: "450-0002", areaCode: "052" },
      { city: "札幌", region: "北海道", regionFull: "北海道", postal: "060-0001", areaCode: "011" },
      { city: "福岡", region: "福岡", regionFull: "福岡県", postal: "810-0001", areaCode: "092" },
      { city: "横浜", region: "神奈川", regionFull: "神奈川県", postal: "220-0011", areaCode: "045" },
      { city: "京都", region: "京都", regionFull: "京都府", postal: "600-8001", areaCode: "075" },
      { city: "神戸", region: "兵庫", regionFull: "兵庫県", postal: "650-0001", areaCode: "078" },
    ],
    phoneStyle: "jp",
    birthdayStyle: "iso",
    emailDomains: ["iubridge.com", "mailinator.com", "temp-mail.org"],
  },
  UK: {
    label: "英国",
    formatHint: "街道：门牌号 + 街道名 + 街道类型；地区：缩写与全称；邮编：字母数字混合（如 SW1A 1AA）；电话：区号 + 4 位 + 4 位；生日：年-月-日。",
    regionLabel: "地区",
    regionFullLabel: "地区全称",
    maleNames: [
      { fullName: "Oliver Smith", chineseName: "奥利弗·史密斯" },
      { fullName: "Harry Jones", chineseName: "哈里·琼斯" },
      { fullName: "Jack Williams", chineseName: "杰克·威廉姆斯" },
      { fullName: "George Brown", chineseName: "乔治·布朗" },
      { fullName: "Thomas Taylor", chineseName: "托马斯·泰勒" },
      { fullName: "Charlie Wilson", chineseName: "查理·威尔逊" },
      { fullName: "Henry Davies", chineseName: "亨利·戴维斯" },
      { fullName: "Arthur Evans", chineseName: "亚瑟·埃文斯" },
    ],
    femaleNames: [
      { fullName: "Amelia Smith", chineseName: "阿米莉亚·史密斯" },
      { fullName: "Olivia Jones", chineseName: "奥利维亚·琼斯" },
      { fullName: "Isla Williams", chineseName: "艾拉·威廉姆斯" },
      { fullName: "Emily Brown", chineseName: "艾米丽·布朗" },
      { fullName: "Poppy Taylor", chineseName: "波比·泰勒" },
      { fullName: "Ava Wilson", chineseName: "艾娃·威尔逊" },
      { fullName: "Florence Davies", chineseName: "弗洛伦斯·戴维斯" },
      { fullName: "Lily Evans", chineseName: "莉莉·埃文斯" },
    ],
    titles: { Male: ["Mr."], Female: ["Ms.", "Mrs.", "Miss"] },
    hairColors: westernHair,
    eyeColors: westernEyeColors,
    occupations: westernOccupations,
    streetNames: ["High", "Church", "Station", "Victoria", "King", "Queen", "Mill", "Park", "Albert", "George", "School", "Bridge"],
    streetSuffixes: ["Street", "Road", "Lane", "Avenue", "Close", "Way", "Gardens"],
    streetStyle: "western",
    cities: [
      { city: "London", region: "ENG", regionFull: "England", postal: "SW1A 1AA", areaCode: "020" },
      { city: "Manchester", region: "ENG", regionFull: "England", postal: "M1 1AE", areaCode: "0161" },
      { city: "Birmingham", region: "ENG", regionFull: "England", postal: "B1 1AA", areaCode: "0121" },
      { city: "Edinburgh", region: "SCT", regionFull: "Scotland", postal: "EH1 1YZ", areaCode: "0131" },
      { city: "Cardiff", region: "WLS", regionFull: "Wales", postal: "CF10 1AA", areaCode: "029" },
      { city: "Belfast", region: "NIR", regionFull: "Northern Ireland", postal: "BT1 1AA", areaCode: "028" },
      { city: "Leeds", region: "ENG", regionFull: "England", postal: "LS1 1UR", areaCode: "0113" },
      { city: "Glasgow", region: "SCT", regionFull: "Scotland", postal: "G1 1AA", areaCode: "0141" },
    ],
    phoneStyle: "uk",
    birthdayStyle: "iso",
    emailDomains: ["iubridge.com", "mailinator.com", "temp-mail.org"],
  },
  CA: {
    label: "加拿大",
    formatHint: "街道：门牌号 + 街道名 + 街道类型；省：两位缩写与省份全称；邮编：字母数字交替（如 K1A 0B1）；电话：3-3-4；生日：年-月-日。",
    regionLabel: "省",
    regionFullLabel: "省份全称",
    maleNames: [
      { fullName: "Liam Smith", chineseName: "利亚姆·史密斯" },
      { fullName: "Noah Tremblay", chineseName: "诺亚·特朗布莱" },
      { fullName: "Ethan Martin", chineseName: "伊森·马丁" },
      { fullName: "Lucas Roy", chineseName: "卢卡斯·罗伊" },
      { fullName: "Owen Gagnon", chineseName: "欧文·加尼翁" },
      { fullName: "Jack Morin", chineseName: "杰克·莫兰" },
      { fullName: "William Lavoie", chineseName: "威廉·拉瓦" },
      { fullName: "Benjamin Fortin", chineseName: "本杰明·福尔坦" },
    ],
    femaleNames: [
      { fullName: "Olivia Smith", chineseName: "奥利维亚·史密斯" },
      { fullName: "Emma Tremblay", chineseName: "艾玛·特朗布莱" },
      { fullName: "Charlotte Martin", chineseName: "夏洛特·马丁" },
      { fullName: "Sophia Roy", chineseName: "索菲亚·罗伊" },
      { fullName: "Ava Gagnon", chineseName: "艾娃·加尼翁" },
      { fullName: "Chloe Morin", chineseName: "克洛伊·莫兰" },
      { fullName: "Alice Lavoie", chineseName: "爱丽丝·拉瓦" },
      { fullName: "Zoe Fortin", chineseName: "佐伊·福尔坦" },
    ],
    titles: { Male: ["Mr."], Female: ["Ms.", "Mrs.", "Miss"] },
    hairColors: westernHair,
    eyeColors: westernEyeColors,
    occupations: westernOccupations,
    streetNames: ["Maple", "Oak", "King", "Queen", "Yonge", "Bloor", "Bay", "Elm", "Pine", "Cedar", "River", "Park"],
    streetSuffixes: ["Street", "Avenue", "Road", "Drive", "Boulevard", "Crescent", "Lane"],
    streetStyle: "western",
    cities: [
      { city: "Toronto", region: "ON", regionFull: "Ontario", postal: "M5V 2T6", areaCode: "416" },
      { city: "Vancouver", region: "BC", regionFull: "British Columbia", postal: "V6B 1A1", areaCode: "604" },
      { city: "Montreal", region: "QC", regionFull: "Quebec", postal: "H3B 2Y5", areaCode: "514" },
      { city: "Calgary", region: "AB", regionFull: "Alberta", postal: "T2P 1J9", areaCode: "403" },
      { city: "Ottawa", region: "ON", regionFull: "Ontario", postal: "K1A 0B1", areaCode: "613" },
      { city: "Edmonton", region: "AB", regionFull: "Alberta", postal: "T5J 2N8", areaCode: "780" },
    ],
    phoneStyle: "ca",
    birthdayStyle: "iso",
    emailDomains: ["iubridge.com", "mailinator.com", "temp-mail.org"],
  },
  AU: {
    label: "澳大利亚",
    formatHint: "街道：门牌号 + 街道名 + 街道类型；州：缩写与州全称；邮编：4 位数字；电话：04xx xxx xxx 手机号；生日：日/月/年。",
    regionLabel: "州",
    regionFullLabel: "州全称",
    maleNames: [
      { fullName: "Jack Wilson", chineseName: "杰克·威尔逊" },
      { fullName: "Oliver Thompson", chineseName: "奥利弗·汤普森" },
      { fullName: "William White", chineseName: "威廉·怀特" },
      { fullName: "Noah Martin", chineseName: "诺亚·马丁" },
      { fullName: "Liam Anderson", chineseName: "利亚姆·安德森" },
      { fullName: "Thomas Ryan", chineseName: "托马斯·瑞安" },
      { fullName: "Lucas Kelly", chineseName: "卢卡斯·凯利" },
      { fullName: "Henry Walker", chineseName: "亨利·沃克" },
    ],
    femaleNames: [
      { fullName: "Charlotte Wilson", chineseName: "夏洛特·威尔逊" },
      { fullName: "Amelia Thompson", chineseName: "阿米莉亚·汤普森" },
      { fullName: "Olivia White", chineseName: "奥利维亚·怀特" },
      { fullName: "Mia Martin", chineseName: "米娅·马丁" },
      { fullName: "Ava Anderson", chineseName: "艾娃·安德森" },
      { fullName: "Grace Ryan", chineseName: "格蕾丝·瑞安" },
      { fullName: "Chloe Kelly", chineseName: "克洛伊·凯利" },
      { fullName: "Ruby Walker", chineseName: "露比·沃克" },
    ],
    titles: { Male: ["Mr."], Female: ["Ms.", "Mrs.", "Miss"] },
    hairColors: westernHair,
    eyeColors: westernEyeColors,
    occupations: westernOccupations,
    streetNames: ["George", "Elizabeth", "Collins", "Flinders", "Bourke", "King", "Queen", "Albert", "Park", "Beach", "Station", "Church"],
    streetSuffixes: ["Street", "Road", "Avenue", "Drive", "Parade", "Court", "Place", "Way"],
    streetStyle: "western",
    cities: [
      { city: "Sydney", region: "NSW", regionFull: "New South Wales", postal: "2000", areaCode: "02" },
      { city: "Melbourne", region: "VIC", regionFull: "Victoria", postal: "3000", areaCode: "03" },
      { city: "Brisbane", region: "QLD", regionFull: "Queensland", postal: "4000", areaCode: "07" },
      { city: "Perth", region: "WA", regionFull: "Western Australia", postal: "6000", areaCode: "08" },
      { city: "Adelaide", region: "SA", regionFull: "South Australia", postal: "5000", areaCode: "08" },
      { city: "Canberra", region: "ACT", regionFull: "Australian Capital Territory", postal: "2600", areaCode: "02" },
    ],
    phoneStyle: "au",
    birthdayStyle: "au",
    emailDomains: ["iubridge.com", "mailinator.com", "temp-mail.org"],
  },
  DE: {
    label: "德国",
    formatHint: "街道：街道名 + 门牌号；联邦州与全称；邮编：5 位数字；电话：区号 + 7 位号码；生日：年-月-日。",
    regionLabel: "联邦州",
    regionFullLabel: "联邦州全称",
    maleNames: [
      { fullName: "Lukas Müller", chineseName: "卢卡斯·穆勒" },
      { fullName: "Leon Schmidt", chineseName: "莱昂·施密特" },
      { fullName: "Finn Schneider", chineseName: "芬恩·施耐德" },
      { fullName: "Paul Fischer", chineseName: "保罗·费舍尔" },
      { fullName: "Elias Weber", chineseName: "伊利亚斯·韦伯" },
      { fullName: "Felix Meyer", chineseName: "费利克斯·迈尔" },
      { fullName: "Jonas Wagner", chineseName: "约纳斯·瓦格纳" },
      { fullName: "Max Becker", chineseName: "马克斯·贝克" },
    ],
    femaleNames: [
      { fullName: "Emma Müller", chineseName: "艾玛·穆勒" },
      { fullName: "Mia Schmidt", chineseName: "米娅·施密特" },
      { fullName: "Hannah Schneider", chineseName: "汉娜·施耐德" },
      { fullName: "Lena Fischer", chineseName: "莉娜·费舍尔" },
      { fullName: "Lea Weber", chineseName: "莉娅·韦伯" },
      { fullName: "Clara Meyer", chineseName: "克拉拉·迈尔" },
      { fullName: "Sophie Wagner", chineseName: "索菲·瓦格纳" },
      { fullName: "Marie Becker", chineseName: "玛丽·贝克" },
    ],
    titles: { Male: ["Herr"], Female: ["Frau"] },
    hairColors: ["Blond", "Braun", "Schwarz", "Rot", "Grau"],
    eyeColors: ["Blau", "Braun", "Grün", "Grau"],
    occupations: ["Softwareentwickler", "Lehrer", "Buchhalter", "Grafikdesigner", "Krankenpfleger", "Projektmanager", "Datenanalyst"],
    streetNames: ["Haupt", "Bahnhof", "Schiller", "Goethe", "Garten", "Berg", "Markt", "Kirch", "Linden", "Schul"],
    streetSuffixes: ["straße", "weg", "allee", "platz"],
    streetStyle: "germany",
    cities: [
      { city: "Berlin", region: "BE", regionFull: "Berlin", postal: "10115", areaCode: "030" },
      { city: "München", region: "BY", regionFull: "Bayern", postal: "80331", areaCode: "089" },
      { city: "Hamburg", region: "HH", regionFull: "Hamburg", postal: "20095", areaCode: "040" },
      { city: "Köln", region: "NW", regionFull: "Nordrhein-Westfalen", postal: "50667", areaCode: "0221" },
      { city: "Frankfurt am Main", region: "HE", regionFull: "Hessen", postal: "60311", areaCode: "069" },
      { city: "Stuttgart", region: "BW", regionFull: "Baden-Württemberg", postal: "70173", areaCode: "0711" },
    ],
    phoneStyle: "de",
    birthdayStyle: "iso",
    emailDomains: ["iubridge.com", "mailinator.com", "temp-mail.org"],
  },
  FR: {
    label: "法国",
    formatHint: "街道：门牌号 + 街道类型 + 街道名；大区与全称；邮编：5 位数字；电话：0x xx xx xx xx；生日：年-月-日。",
    regionLabel: "大区",
    regionFullLabel: "大区全称",
    maleNames: [
      { fullName: "Lucas Martin", chineseName: "卢卡斯·马丁" },
      { fullName: "Hugo Bernard", chineseName: "雨果·伯纳德" },
      { fullName: "Louis Dubois", chineseName: "路易·杜布瓦" },
      { fullName: "Gabriel Thomas", chineseName: "加布里埃尔·托马斯" },
      { fullName: "Nathan Robert", chineseName: "纳坦·罗伯特" },
      { fullName: "Théo Richard", chineseName: "泰奥·理查德" },
      { fullName: "Enzo Petit", chineseName: "恩佐·珀蒂" },
      { fullName: "Maxime Durand", chineseName: "马克西姆·杜兰" },
    ],
    femaleNames: [
      { fullName: "Emma Martin", chineseName: "艾玛·马丁" },
      { fullName: "Léa Bernard", chineseName: "蕾雅·伯纳德" },
      { fullName: "Chloé Dubois", chineseName: "克洛伊·杜布瓦" },
      { fullName: "Manon Thomas", chineseName: "玛侬·托马斯" },
      { fullName: "Camille Robert", chineseName: "卡米尔·罗伯特" },
      { fullName: "Sarah Richard", chineseName: "莎拉·理查德" },
      { fullName: "Julie Petit", chineseName: "朱莉·珀蒂" },
      { fullName: "Clara Durand", chineseName: "克拉拉·杜兰" },
    ],
    titles: { Male: ["M."], Female: ["Mme", "Mlle"] },
    hairColors: westernHair,
    eyeColors: westernEyeColors,
    occupations: ["Ingénieur logiciel", "Professeur", "Comptable", "Designer graphique", "Infirmier", "Chef de projet", "Analyste de données"],
    streetNames: ["de Rivoli", "Victor Hugo", "de la Paix", "des Champs-Élysées", "Saint-Honoré", "de la République", "du Général de Gaulle", "Pasteur", "Jean Jaurès", "de la Gare"],
    streetSuffixes: ["Rue", "Avenue", "Boulevard", "Place", "Impasse"],
    streetStyle: "france",
    cities: [
      { city: "Paris", region: "IDF", regionFull: "Île-de-France", postal: "75001", areaCode: "01" },
      { city: "Lyon", region: "ARA", regionFull: "Auvergne-Rhône-Alpes", postal: "69001", areaCode: "04" },
      { city: "Marseille", region: "PAC", regionFull: "Provence-Alpes-Côte d'Azur", postal: "13001", areaCode: "04" },
      { city: "Toulouse", region: "OCC", regionFull: "Occitanie", postal: "31000", areaCode: "05" },
      { city: "Nice", region: "PAC", regionFull: "Provence-Alpes-Côte d'Azur", postal: "06000", areaCode: "04" },
      { city: "Bordeaux", region: "NAQ", regionFull: "Nouvelle-Aquitaine", postal: "33000", areaCode: "05" },
    ],
    phoneStyle: "fr",
    birthdayStyle: "iso",
    emailDomains: ["iubridge.com", "mailinator.com", "temp-mail.org"],
  },
  IT: {
    label: "意大利",
    formatHint: "街道：街道类型 + 街道名 + 门牌号；大区与全称；邮编：5 位数字；电话：区号 + 4 位 + 4 位；生日：年-月-日。",
    regionLabel: "大区",
    regionFullLabel: "大区全称",
    maleNames: [
      { fullName: "Leonardo Rossi", chineseName: "莱昂纳多·罗西" },
      { fullName: "Francesco Russo", chineseName: "弗朗切斯科·鲁索" },
      { fullName: "Alessandro Ferrari", chineseName: "亚历山德罗·费拉里" },
      { fullName: "Lorenzo Esposito", chineseName: "洛伦佐·埃斯波西托" },
      { fullName: "Matteo Bianchi", chineseName: "马泰奥·比安基" },
      { fullName: "Andrea Romano", chineseName: "安德烈亚·罗马诺" },
      { fullName: "Marco Colombo", chineseName: "马尔科·科隆博" },
      { fullName: "Davide Ricci", chineseName: "达维德·里奇" },
    ],
    femaleNames: [
      { fullName: "Sofia Rossi", chineseName: "索菲亚·罗西" },
      { fullName: "Giulia Russo", chineseName: "朱莉娅·鲁索" },
      { fullName: "Aurora Ferrari", chineseName: "奥罗拉·费拉里" },
      { fullName: "Alice Esposito", chineseName: "爱丽丝·埃斯波西托" },
      { fullName: "Ginevra Bianchi", chineseName: "吉内芙拉·比安基" },
      { fullName: "Chiara Romano", chineseName: "基娅拉·罗马诺" },
      { fullName: "Elena Colombo", chineseName: "埃莱娜·科隆博" },
      { fullName: "Martina Ricci", chineseName: "马丁娜·里奇" },
    ],
    titles: { Male: ["Sig."], Female: ["Sig.ra", "Sig.na"] },
    hairColors: westernHair,
    eyeColors: westernEyeColors,
    occupations: ["Ingegnere del software", "Insegnante", "Commercialista", "Designer", "Infermiere", "Project Manager", "Analista dati"],
    streetNames: ["Via Roma", "Via Milano", "Corso Vittorio Emanuele", "Piazza Garibaldi", "Viale Marconi", "Via Dante", "Via Verdi", "Corso Cavour", "Via Nazionale", "Via Mazzini"],
    streetStyle: "italy",
    cities: [
      { city: "Roma", region: "RM", regionFull: "Lazio", postal: "00100", areaCode: "06" },
      { city: "Milano", region: "MI", regionFull: "Lombardia", postal: "20100", areaCode: "02" },
      { city: "Napoli", region: "NA", regionFull: "Campania", postal: "80100", areaCode: "081" },
      { city: "Torino", region: "TO", regionFull: "Piemonte", postal: "10100", areaCode: "011" },
      { city: "Firenze", region: "FI", regionFull: "Toscana", postal: "50100", areaCode: "055" },
      { city: "Venezia", region: "VE", regionFull: "Veneto", postal: "30100", areaCode: "041" },
    ],
    phoneStyle: "it",
    birthdayStyle: "iso",
    emailDomains: ["iubridge.com", "mailinator.com", "temp-mail.org"],
  },
  ES: {
    label: "西班牙",
    formatHint: "街道：街道类型 + 街道名 + 门牌号；自治区与全称；邮编：5 位数字；电话：区号 + 3 位 + 2 位 + 2 位；生日：年-月-日。",
    regionLabel: "自治区",
    regionFullLabel: "自治区全称",
    maleNames: [
      { fullName: "Hugo García", chineseName: "雨果·加西亚" },
      { fullName: "Mateo Martínez", chineseName: "马特奥·马丁内斯" },
      { fullName: "Lucas López", chineseName: "卢卡斯·洛佩斯" },
      { fullName: "Daniel Sánchez", chineseName: "丹尼尔·桑切斯" },
      { fullName: "Pablo Pérez", chineseName: "巴勃罗·佩雷斯" },
      { fullName: "Álvaro Gómez", chineseName: "阿尔瓦罗·戈麦斯" },
      { fullName: "Javier Ruiz", chineseName: "哈维尔·鲁伊斯" },
      { fullName: "Sergio Díaz", chineseName: "塞尔吉奥·迪亚斯" },
    ],
    femaleNames: [
      { fullName: "Lucía García", chineseName: "露西亚·加西亚" },
      { fullName: "Sofía Martínez", chineseName: "索菲亚·马丁内斯" },
      { fullName: "Martina López", chineseName: "马丁娜·洛佩斯" },
      { fullName: "Paula Sánchez", chineseName: "保拉·桑切斯" },
      { fullName: "Elena Pérez", chineseName: "埃莱娜·佩雷斯" },
      { fullName: "Carla Gómez", chineseName: "卡拉·戈麦斯" },
      { fullName: "Sara Ruiz", chineseName: "萨拉·鲁伊斯" },
      { fullName: "Alba Díaz", chineseName: "阿尔巴·迪亚斯" },
    ],
    titles: { Male: ["Sr."], Female: ["Sra.", "Srta."] },
    hairColors: westernHair,
    eyeColors: westernEyeColors,
    occupations: ["Ingeniero de software", "Profesor", "Contador", "Diseñador gráfico", "Enfermero", "Gerente de proyectos", "Analista de datos"],
    streetNames: ["Calle Mayor", "Avenida de la Constitución", "Plaza Mayor", "Paseo del Prado", "Calle Real", "Calle del Sol", "Avenida de América", "Calle de Cervantes", "Calle de Goya", "Calle Nueva"],
    streetStyle: "spain",
    cities: [
      { city: "Madrid", region: "MD", regionFull: "Comunidad de Madrid", postal: "28001", areaCode: "91" },
      { city: "Barcelona", region: "CT", regionFull: "Cataluña", postal: "08001", areaCode: "93" },
      { city: "Valencia", region: "VC", regionFull: "Comunidad Valenciana", postal: "46001", areaCode: "96" },
      { city: "Sevilla", region: "AN", regionFull: "Andalucía", postal: "41001", areaCode: "95" },
      { city: "Bilbao", region: "PV", regionFull: "País Vasco", postal: "48001", areaCode: "94" },
      { city: "Málaga", region: "AN", regionFull: "Andalucía", postal: "29001", areaCode: "95" },
    ],
    phoneStyle: "es",
    birthdayStyle: "iso",
    emailDomains: ["iubridge.com", "mailinator.com", "temp-mail.org"],
  },
  KR: {
    label: "韩国",
    formatHint: "街道：道路名 + 门牌号；市/道与全称；邮编：5 位数字；电话：010-4-4；生日：年-月-日。",
    regionLabel: "市/道",
    regionFullLabel: "市/道全称",
    maleNames: [
      { fullName: "Kim Min-jun", chineseName: "金敏俊" },
      { fullName: "Lee Ji-hoon", chineseName: "李智勋" },
      { fullName: "Park Hyun-woo", chineseName: "朴贤宇" },
      { fullName: "Choi Jun-ho", chineseName: "崔俊浩" },
      { fullName: "Jung Woo-jin", chineseName: "郑宇镇" },
      { fullName: "Kang Min-hyuk", chineseName: "姜民赫" },
      { fullName: "Cho Seung-hyun", chineseName: "赵成贤" },
      { fullName: "Yoon Jae-hyuk", chineseName: "尹在赫" },
    ],
    femaleNames: [
      { fullName: "Kim Seo-yeon", chineseName: "金瑞妍" },
      { fullName: "Lee Ji-soo", chineseName: "李智秀" },
      { fullName: "Park Eun-jung", chineseName: "朴恩静" },
      { fullName: "Choi Soo-bin", chineseName: "崔秀彬" },
      { fullName: "Jung Ah-rin", chineseName: "郑雅琳" },
      { fullName: "Kang Hye-won", chineseName: "姜惠媛" },
      { fullName: "Cho Yoon-ah", chineseName: "赵允儿" },
      { fullName: "Yoon Ji-eun", chineseName: "尹智恩" },
    ],
    titles: { Male: ["님"], Female: ["님"] },
    hairColors: ["黑色", "深棕", "棕色", "浅棕"],
    eyeColors: ["深棕", "黑色", "棕色"],
    occupations: ["소프트웨어 엔지니어", "교사", "회계사", "디자이너", "간호사", "프로젝트 매니저", "데이터 분석가"],
    streetNames: ["테헤란로", "강남대로", "종로", "세종대로", "을지로", "한강대로", "올림픽로", "반포대로", "압구정로", "명동길"],
    streetStyle: "korea",
    cities: [
      { city: "서울", region: "서울", regionFull: "서울특별시", postal: "04524", areaCode: "02" },
      { city: "부산", region: "부산", regionFull: "부산광역시", postal: "48058", areaCode: "051" },
      { city: "인천", region: "인천", regionFull: "인천광역시", postal: "21554", areaCode: "032" },
      { city: "대구", region: "대구", regionFull: "대구광역시", postal: "41911", areaCode: "053" },
      { city: "대전", region: "대전", regionFull: "대전광역시", postal: "34126", areaCode: "042" },
      { city: "광주", region: "광주", regionFull: "광주광역시", postal: "61947", areaCode: "062" },
    ],
    phoneStyle: "kr",
    birthdayStyle: "iso",
    emailDomains: ["iubridge.com", "mailinator.com", "temp-mail.org"],
  },
  SG: {
    label: "新加坡",
    formatHint: "街道：门牌号 + 街道名 + 街道类型；区域与全称；邮编：6 位数字；电话：+65 8 位号码；生日：年-月-日。",
    regionLabel: "区域",
    regionFullLabel: "区域全称",
    maleNames: [
      { fullName: "Wei Ming Tan", chineseName: "陈伟明" },
      { fullName: "Jia Hao Lim", chineseName: "林嘉豪" },
      { fullName: "Jun Wei Lee", chineseName: "李俊伟" },
      { fullName: "Kai Wen Ong", chineseName: "王凯文" },
      { fullName: "Zhi Hao Ng", chineseName: "黄志豪" },
      { fullName: "Yi Fan Chua", chineseName: "蔡毅帆" },
      { fullName: "Rui En Goh", chineseName: "吴瑞恩" },
      { fullName: "Yong Sheng Teo", chineseName: "张永盛" },
    ],
    femaleNames: [
      { fullName: "Xin Yi Tan", chineseName: "陈欣怡" },
      { fullName: "Jia Yi Lim", chineseName: "林佳怡" },
      { fullName: "Hui Min Lee", chineseName: "李慧敏" },
      { fullName: "Yu Xuan Ong", chineseName: "王雨萱" },
      { fullName: "Shi Qi Ng", chineseName: "黄诗琪" },
      { fullName: "En Xin Chua", chineseName: "蔡恩欣" },
      { fullName: "Mei Ling Goh", chineseName: "吴美玲" },
      { fullName: "Jia Min Teo", chineseName: "张佳敏" },
    ],
    titles: { Male: ["Mr."], Female: ["Ms.", "Mrs.", "Miss"] },
    hairColors: ["Black", "Dark Brown", "Brown"],
    eyeColors: ["Dark Brown", "Brown", "Black"],
    occupations: ["Software Engineer", "Teacher", "Accountant", "Graphic Designer", "Nurse", "Project Manager", "Data Analyst", "Marketing Executive"],
    streetNames: ["Orchard", "Serangoon", "Bukit Timah", "Marina", "Raffles", "Changi", "Beach", "River Valley", "Alexandra", "Jurong"],
    streetSuffixes: ["Road", "Avenue", "Street", "Drive", "Lane", "Way"],
    streetStyle: "western",
    cities: [
      { city: "Downtown Core", region: "SG", regionFull: "Republic of Singapore", postal: "018956", areaCode: "65" },
      { city: "Jurong East", region: "West", regionFull: "West Region", postal: "600123", areaCode: "65" },
      { city: "Tampines", region: "East", regionFull: "East Region", postal: "529536", areaCode: "65" },
      { city: "Woodlands", region: "North", regionFull: "North Region", postal: "730001", areaCode: "65" },
      { city: "Queenstown", region: "Central", regionFull: "Central Region", postal: "149053", areaCode: "65" },
      { city: "Punggol", region: "NE", regionFull: "North-East Region", postal: "828801", areaCode: "65" },
    ],
    phoneStyle: "sg",
    birthdayStyle: "iso",
    emailDomains: ["iubridge.com", "mailinator.com", "temp-mail.org"],
  },
  BR: {
    label: "巴西",
    formatHint: "街道：街道类型 + 街道名 + 门牌号；州与州全称；邮编：5 位-3 位；电话：(区号) 9xxxx-xxxx；生日：年-月-日。",
    regionLabel: "州",
    regionFullLabel: "州全称",
    maleNames: [
      { fullName: "João Silva", chineseName: "若昂·席尔瓦" },
      { fullName: "Pedro Santos", chineseName: "佩德罗·桑托斯" },
      { fullName: "Lucas Oliveira", chineseName: "卢卡斯·奥利维拉" },
      { fullName: "Gabriel Souza", chineseName: "加布里埃尔·索萨" },
      { fullName: "Matheus Lima", chineseName: "马特乌斯·利马" },
      { fullName: "Rafael Pereira", chineseName: "拉斐尔·佩雷拉" },
      { fullName: "Bruno Costa", chineseName: "布鲁诺·科斯塔" },
      { fullName: "Thiago Almeida", chineseName: "蒂亚戈·阿尔梅达" },
    ],
    femaleNames: [
      { fullName: "Maria Silva", chineseName: "玛丽亚·席尔瓦" },
      { fullName: "Ana Santos", chineseName: "安娜·桑托斯" },
      { fullName: "Juliana Oliveira", chineseName: "朱莉安娜·奥利维拉" },
      { fullName: "Fernanda Souza", chineseName: "费尔南达·索萨" },
      { fullName: "Camila Lima", chineseName: "卡米拉·利马" },
      { fullName: "Larissa Pereira", chineseName: "拉里萨·佩雷拉" },
      { fullName: "Beatriz Costa", chineseName: "贝阿特丽斯·科斯塔" },
      { fullName: "Mariana Almeida", chineseName: "玛丽安娜·阿尔梅达" },
    ],
    titles: { Male: ["Sr."], Female: ["Sra.", "Srta."] },
    hairColors: ["Preto", "Castanho", "Loiro", "Ruivo"],
    eyeColors: ["Castanho", "Azul", "Verde", "Preto"],
    occupations: ["Engenheiro de Software", "Professor", "Contador", "Designer", "Enfermeiro", "Gerente de Projetos", "Analista de Dados"],
    streetNames: ["Paulista", "Rio Branco", "das Flores", "Getúlio Vargas", "Santos Dumont", "Atlântica", "Ipiranga", "da República", "Brasil", "XV de Novembro"],
    streetStyle: "brazil",
    cities: [
      { city: "São Paulo", region: "SP", regionFull: "São Paulo", postal: "01000-000", areaCode: "11" },
      { city: "Rio de Janeiro", region: "RJ", regionFull: "Rio de Janeiro", postal: "20000-000", areaCode: "21" },
      { city: "Brasília", region: "DF", regionFull: "Distrito Federal", postal: "70000-000", areaCode: "61" },
      { city: "Belo Horizonte", region: "MG", regionFull: "Minas Gerais", postal: "30000-000", areaCode: "31" },
      { city: "Curitiba", region: "PR", regionFull: "Paraná", postal: "80000-000", areaCode: "41" },
      { city: "Salvador", region: "BA", regionFull: "Bahia", postal: "40000-000", areaCode: "71" },
    ],
    phoneStyle: "br",
    birthdayStyle: "iso",
    emailDomains: ["iubridge.com", "mailinator.com", "temp-mail.org"],
  },
};

export interface GeneratedIdentity {
  fullName: string;
  chineseName: string;
  gender: Gender;
  birthday: string;
  age: number;
  zodiac: string;
  title: string;
  hairColor: string;
  eyeColor: string;
  occupation: string;
}

export interface GeneratedAddress {
  street: string;
  line2: string;
  city: string;
  region: string;
  regionFull: string;
  postalCode: string;
  country: string;
  countryCode: AddressCountry;
  timezone: string;
  phone: string;
  email: string;
  fullAddress: string;
}

export interface GeneratedProfile {
  country: AddressCountry;
  identity: GeneratedIdentity;
  address: GeneratedAddress;
}

export interface ProfileField {
  key: string;
  label: string;
  value: string;
}

function pick<T>(items: readonly T[], random: () => number): T {
  const index = Math.min(items.length - 1, Math.max(0, Math.floor(random() * items.length)));
  return items[index]!;
}

function digits(count: number, random: () => number) {
  return Array.from({ length: count }, () => Math.floor(random() * 10)).join("");
}

function letter(random: () => number) {
  return String.fromCharCode(65 + Math.floor(random() * 26));
}

function streetOf(data: CountryData, random: () => number) {
  const name = pick(data.streetNames, random);
  if (data.streetStyle === "china") return `${name} ${1 + Math.floor(random() * 899)} 号`;
  if (data.streetStyle === "japan") {
    return `${name}${1 + Math.floor(random() * 5)}丁目${1 + Math.floor(random() * 20)}番${1 + Math.floor(random() * 30)}号`;
  }
  if (data.streetStyle === "germany") {
    return `${name}${pick(data.streetSuffixes ?? ["straße"], random)} ${1 + Math.floor(random() * 199)}`;
  }
  if (data.streetStyle === "france") {
    return `${1 + Math.floor(random() * 199)} ${pick(data.streetSuffixes ?? ["Rue"], random)} ${name}`;
  }
  if (data.streetStyle === "italy" || data.streetStyle === "spain") {
    return `${name} ${1 + Math.floor(random() * 199)}`;
  }
  if (data.streetStyle === "korea") {
    return `${name} ${1 + Math.floor(random() * 299)}`;
  }
  if (data.streetStyle === "brazil") {
    return `${pick(["Rua", "Avenida", "Praça", "Alameda"], random)} ${name}, ${1 + Math.floor(random() * 1999)}`;
  }
  return `${1 + Math.floor(random() * 9999)} ${name} ${pick(data.streetSuffixes ?? ["Street"], random)}`;
}

function postalOf(country: AddressCountry, city: CityEntry, random: () => number) {
  if (country === "US") return `${city.postal.slice(0, 3)}${digits(2, random)}`;
  if (country === "CN") return `${city.postal.slice(0, 4)}${digits(2, random)}`;
  if (country === "JP") return `${city.postal.slice(0, 4)}${digits(4, random)}`;
  if (country === "CA") return `${letter(random)}${digits(1, random)}${letter(random)} ${digits(1, random)}${letter(random)}${digits(1, random)}`;
  if (country === "AU") return `${city.postal.slice(0, 2)}${digits(2, random)}`;
  if (country === "DE") return `${city.postal.slice(0, 3)}${digits(2, random)}`;
  if (country === "FR" || country === "IT" || country === "ES") return `${city.postal.slice(0, 2)}${digits(3, random)}`;
  if (country === "KR") return `${city.postal.slice(0, 3)}${digits(2, random)}`;
  if (country === "SG") return `${city.postal.slice(0, 2)}${digits(4, random)}`;
  if (country === "BR") return `${digits(5, random)}-${digits(3, random)}`;
  return city.postal;
}

function phoneOf(data: CountryData, city: CityEntry, random: () => number) {
  if (data.phoneStyle === "us" || data.phoneStyle === "ca") {
    return `${city.areaCode}-${200 + Math.floor(random() * 800)}-${1000 + Math.floor(random() * 9000)}`;
  }
  if (data.phoneStyle === "uk") return `${city.areaCode} ${4000 + Math.floor(random() * 5000)} ${1000 + Math.floor(random() * 9000)}`;
  if (data.phoneStyle === "cn") {
    const prefix = pick(["138", "139", "150", "151", "158", "159", "186", "187", "188", "189"], random);
    return `${prefix}-${1000 + Math.floor(random() * 9000)}-${1000 + Math.floor(random() * 9000)}`;
  }
  if (data.phoneStyle === "au") return `04${digits(2, random)} ${digits(3, random)} ${digits(3, random)}`;
  if (data.phoneStyle === "de") return `${city.areaCode} ${1000000 + Math.floor(random() * 9000000)}`;
  if (data.phoneStyle === "fr") return `${city.areaCode} ${digits(2, random)} ${digits(2, random)} ${digits(2, random)} ${digits(2, random)}`;
  if (data.phoneStyle === "it") return `${city.areaCode} ${digits(4, random)} ${digits(4, random)}`;
  if (data.phoneStyle === "es") return `${city.areaCode} ${digits(3, random)} ${digits(2, random)} ${digits(2, random)}`;
  if (data.phoneStyle === "kr") return `010-${digits(4, random)}-${digits(4, random)}`;
  if (data.phoneStyle === "sg") return `+65 ${8 + Math.floor(random() * 2)}${digits(3, random)} ${digits(4, random)}`;
  if (data.phoneStyle === "br") return `(${city.areaCode}) 9${digits(4, random)}-${digits(4, random)}`;
  return `${city.areaCode}-${1000 + Math.floor(random() * 9000)}-${1000 + Math.floor(random() * 9000)}`;
}

function birthdayParts(random: () => number) {
  return {
    year: 1950 + Math.floor(random() * 55),
    month: 1 + Math.floor(random() * 12),
    day: 1 + Math.floor(random() * 28),
  };
}

function formatBirthday(style: CountryData["birthdayStyle"], { year, month, day }: { year: number; month: number; day: number }) {
  const pad = (value: number) => String(value).padStart(2, "0");
  if (style === "us") return `${month}/${day}/${year}`;
  if (style === "au") return `${pad(day)}/${pad(month)}/${year}`;
  return `${year}-${pad(month)}-${pad(day)}`;
}

function ageOf({ year, month, day }: { year: number; month: number; day: number }) {
  const now = new Date();
  let age = now.getFullYear() - year;
  if (now.getMonth() + 1 < month || (now.getMonth() + 1 === month && now.getDate() < day)) age -= 1;
  return Math.max(0, age);
}

function zodiacOf(month: number, day: number) {
  return day < zodiacCutoffs[month - 1] ? zodiacNames[month - 1] : zodiacNames[month % 12];
}

function line2Of(country: AddressCountry, random: () => number) {
  if (country === "CN") return `${1 + Math.floor(random() * 20)} 单元 ${101 + Math.floor(random() * 2400)} 室`;
  if (country === "JP") return `${pick(["メゾン", "ハイツ", "コーポ"], random)} ${1 + Math.floor(random() * 99)} 号室`;
  if (country === "DE") return `Wohnung ${1 + Math.floor(random() * 99)}`;
  if (country === "FR") return `Appartement ${1 + Math.floor(random() * 99)}`;
  if (country === "IT") return `Interno ${1 + Math.floor(random() * 99)}`;
  if (country === "ES") return `Piso ${1 + Math.floor(random() * 9)}${pick(["A", "B", "C", "D"], random)}`;
  if (country === "KR") return `${1 + Math.floor(random() * 20)}층 ${101 + Math.floor(random() * 900)}호`;
  if (country === "SG") return `#${2 + Math.floor(random() * 30)}-${10 + Math.floor(random() * 90)}`;
  if (country === "BR") return `Apto ${1 + Math.floor(random() * 99)}`;
  return `${pick(["Apt", "Suite", "Unit"], random)} ${1 + Math.floor(random() * 999)}`;
}

function fullAddressOf(country: AddressCountry, address: Omit<GeneratedAddress, "fullAddress">) {
  const english = countryEnglishNames[country];
  if (country === "CN") {
    return `中国 ${address.regionFull}${address.regionFull.includes(address.city) ? "" : ` ${address.city}`} ${address.street} ${address.line2}`;
  }
  if (country === "JP") {
    const area = address.regionFull.includes(address.city) ? address.regionFull : `${address.regionFull}${address.city}`;
    return `〒${address.postalCode} ${area}${address.street} ${address.line2}`;
  }
  if (country === "DE") return `${address.street}, ${address.line2}, ${address.postalCode} ${address.city}, ${english}`;
  if (country === "FR" || country === "IT" || country === "ES") {
    return `${address.street}, ${address.line2}, ${address.postalCode} ${address.city}, ${english}`;
  }
  if (country === "KR") {
    return `${english} ${address.regionFull} ${address.city} ${address.street} ${address.line2} (${address.postalCode})`;
  }
  if (country === "SG") return `${address.street}, ${address.line2}, ${address.city} ${address.postalCode}, ${english}`;
  if (country === "BR") return `${address.street}, ${address.line2}, ${address.city} - ${address.region}, ${address.postalCode}, ${english}`;
  return `${address.street}, ${address.line2}, ${address.city}, ${address.region} ${address.postalCode}, ${english}`;
}

function emailOf(data: CountryData, random: () => number) {
  const length = 8 + Math.floor(random() * 5);
  const local = Array.from({ length }, () => String.fromCharCode(97 + Math.floor(random() * 26))).join("");
  return `${local}@${pick(data.emailDomains, random)}`;
}

export function generateAddressProfile(country: AddressCountry, random: () => number = Math.random): GeneratedProfile {
  const data = addressData[country];
  const gender: Gender = random() < 0.5 ? "Male" : "Female";
  const name = pick(gender === "Male" ? data.maleNames : data.femaleNames, random);
  const city = pick(data.cities, random);
  const birthday = birthdayParts(random);
  const addressBase = {
    street: streetOf(data, random),
    line2: line2Of(country, random),
    city: city.city,
    region: city.region,
    regionFull: city.regionFull,
    postalCode: postalOf(country, city, random),
    country: data.label,
    countryCode: country,
    timezone: cityTimezones[`${country}:${city.city}`] ?? defaultTimezones[country],
    phone: phoneOf(data, city, random),
    email: emailOf(data, random),
  };
  return {
    country,
    identity: {
      fullName: name.fullName,
      chineseName: name.chineseName,
      gender,
      birthday: formatBirthday(data.birthdayStyle, birthday),
      age: ageOf(birthday),
      zodiac: zodiacOf(birthday.month, birthday.day),
      title: pick(data.titles[gender], random),
      hairColor: pick(data.hairColors, random),
      eyeColor: pick(data.eyeColors, random),
      occupation: pick(data.occupations, random),
    },
    address: {
      ...addressBase,
      fullAddress: fullAddressOf(country, addressBase),
    },
  };
}

export function profileFields(profile: GeneratedProfile) {
  const data = addressData[profile.country];
  const identity: ProfileField[] = [
    { key: "fullName", label: "全名", value: profile.identity.fullName },
    { key: "chineseName", label: "中文名", value: profile.identity.chineseName },
    { key: "gender", label: "性别", value: profile.identity.gender },
    { key: "birthday", label: "生日", value: profile.identity.birthday },
    { key: "age", label: "年龄", value: `${profile.identity.age} 岁` },
    { key: "zodiac", label: "星座", value: profile.identity.zodiac },
    { key: "title", label: "Title", value: profile.identity.title },
    { key: "hairColor", label: "头发颜色", value: profile.identity.hairColor },
    { key: "eyeColor", label: "眼睛颜色", value: profile.identity.eyeColor },
    { key: "occupation", label: "职业", value: profile.identity.occupation },
  ];
  const address: ProfileField[] = [
    { key: "street", label: "街道", value: profile.address.street },
    { key: "line2", label: "补充地址", value: profile.address.line2 },
    { key: "city", label: "城市", value: profile.address.city },
    { key: "region", label: data.regionLabel, value: profile.address.region },
    { key: "regionFull", label: data.regionFullLabel, value: profile.address.regionFull },
    { key: "postalCode", label: "邮编", value: profile.address.postalCode },
    { key: "country", label: "国家/地区", value: `${profile.address.country} (${profile.address.countryCode})` },
    { key: "timezone", label: "时区", value: profile.address.timezone },
    { key: "phone", label: "电话号码", value: profile.address.phone },
    { key: "email", label: "临时邮箱", value: profile.address.email },
    { key: "fullAddress", label: "地址全称", value: profile.address.fullAddress },
  ];
  return { identity, address };
}

export function regenerateProfileSection(profile: GeneratedProfile, section: "identity" | "address", random: () => number = Math.random): GeneratedProfile {
  const next = generateAddressProfile(profile.country, random);
  return section === "identity"
    ? { ...profile, identity: next.identity }
    : { ...profile, address: next.address };
}

export function formatProfileText(profile: GeneratedProfile) {
  const { identity, address } = profileFields(profile);
  return [
    `国家/地区：${addressData[profile.country].label}`,
    "",
    "【基本资料】",
    ...identity.map(({ label, value }) => `${label}：${value}`),
    "",
    "【地址】",
    ...address.map(({ label, value }) => `${label}：${value}`),
  ].join("\n");
}
