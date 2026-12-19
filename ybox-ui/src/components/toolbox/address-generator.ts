export const addressCountries = ["US", "CN", "JP", "UK", "CA", "AU", "DE"] as const;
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
  streetNames: string[];
  streetSuffixes?: string[];
  streetStyle: "western" | "china" | "japan" | "germany";
  cities: CityEntry[];
  phoneStyle: "us" | "uk" | "cn" | "jp" | "ca" | "au" | "de";
  birthdayStyle: "us" | "iso" | "au";
  emailDomains: string[];
}

const westernHair = ["Blond", "Brown", "Black", "Red", "Gray", "Auburn"];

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
};

export interface GeneratedIdentity {
  fullName: string;
  chineseName: string;
  gender: Gender;
  birthday: string;
  title: string;
  hairColor: string;
}

export interface GeneratedAddress {
  street: string;
  city: string;
  region: string;
  regionFull: string;
  postalCode: string;
  phone: string;
  email: string;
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
  return `${1 + Math.floor(random() * 9999)} ${name} ${pick(data.streetSuffixes ?? ["Street"], random)}`;
}

function postalOf(country: AddressCountry, city: CityEntry, random: () => number) {
  if (country === "US") return `${city.postal.slice(0, 3)}${digits(2, random)}`;
  if (country === "CN") return `${city.postal.slice(0, 4)}${digits(2, random)}`;
  if (country === "JP") return `${city.postal.slice(0, 4)}${digits(4, random)}`;
  if (country === "CA") return `${letter(random)}${digits(1, random)}${letter(random)} ${digits(1, random)}${letter(random)}${digits(1, random)}`;
  if (country === "AU") return `${city.postal.slice(0, 2)}${digits(2, random)}`;
  if (country === "DE") return `${city.postal.slice(0, 3)}${digits(2, random)}`;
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
  return `${city.areaCode}-${1000 + Math.floor(random() * 9000)}-${1000 + Math.floor(random() * 9000)}`;
}

function birthdayOf(data: CountryData, random: () => number) {
  const year = 1950 + Math.floor(random() * 55);
  const month = 1 + Math.floor(random() * 12);
  const day = 1 + Math.floor(random() * 28);
  const pad = (value: number) => String(value).padStart(2, "0");
  if (data.birthdayStyle === "us") return `${month}/${day}/${year}`;
  if (data.birthdayStyle === "au") return `${pad(day)}/${pad(month)}/${year}`;
  return `${year}-${pad(month)}-${pad(day)}`;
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
  return {
    country,
    identity: {
      fullName: name.fullName,
      chineseName: name.chineseName,
      gender,
      birthday: birthdayOf(data, random),
      title: pick(data.titles[gender], random),
      hairColor: pick(data.hairColors, random),
    },
    address: {
      street: streetOf(data, random),
      city: city.city,
      region: city.region,
      regionFull: city.regionFull,
      postalCode: postalOf(country, city, random),
      phone: phoneOf(data, city, random),
      email: emailOf(data, random),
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
    { key: "title", label: "Title", value: profile.identity.title },
    { key: "hairColor", label: "头发颜色", value: profile.identity.hairColor },
  ];
  const address: ProfileField[] = [
    { key: "street", label: "街道", value: profile.address.street },
    { key: "city", label: "城市", value: profile.address.city },
    { key: "region", label: data.regionLabel, value: profile.address.region },
    { key: "regionFull", label: data.regionFullLabel, value: profile.address.regionFull },
    { key: "postalCode", label: "邮编", value: profile.address.postalCode },
    { key: "phone", label: "电话号码", value: profile.address.phone },
    { key: "email", label: "临时邮箱", value: profile.address.email },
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
