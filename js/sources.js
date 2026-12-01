// הגדרות ברירת מחדל של מקורות החיפוש
// אפשר לערוך מתוך האפליקציה (הגדרות ← מקורות) – מומלץ להדביק כתובת חיפוש מסוננת מהאתר עצמו
export const YAD2_REGION_SLUGS = {
  'תל אביב והסביבה': 'tel-aviv-area',
  'מרכז והשרון': 'center-and-sharon',
  'ירושלים והסביבה': 'jerusalem-area',
  'מישור החוף הצפוני': 'coastal-north',
  'צפון והעמקים': 'north-and-valleys',
  'דרום': 'south',
  'יהודה ושומרון': 'judea-samaria',
};

export function yad2UrlsForRegions(regions) {
  const list = (regions && regions.length ? regions : ['מרכז והשרון']).map((r) => YAD2_REGION_SLUGS[r]).filter(Boolean);
  return list.map((slug) => `https://www.yad2.co.il/realestate/commercial/${slug}`);
}

export const DEFAULT_SOURCES = [
  {
    id: 'yad2',
    name: 'יד2',
    enabled: true,
    siteUrl: 'https://www.yad2.co.il/realestate/commercial',
    urls: yad2UrlsForRegions(['מרכז והשרון', 'תל אביב והסביבה']),
    itemPattern: '/realestate/item/',
    itemUrl: 'https://www.yad2.co.il/realestate/item/{id}',
    maxPages: 3,
    pageParam: 'page',
  },
  {
    id: 'madlan',
    name: 'מדלן',
    enabled: true,
    siteUrl: 'https://www.madlan.co.il/commercial/storerooms-for-rent/ישראל',
    urls: ['https://www.madlan.co.il/commercial/storerooms-for-rent/ישראל'],
    itemPattern: '/listings/',
    itemUrl: 'https://www.madlan.co.il/listings/{id}',
    maxPages: 1,
  },
  {
    id: 'komo',
    name: 'קומו',
    enabled: true,
    siteUrl: 'https://www.komo.co.il/code/nadlan/apartments-for-rent.asp?nehes=22',
    urls: [
      'https://www.komo.co.il/code/nadlan/apartments-for-rent.asp?nehes=22',
      'https://www.komo.co.il/code/nadlan/apartments-for-rent.asp?nehes=28',
    ],
    itemPattern: 'modaaNum=|details|modaa\\.asp',
    maxPages: 1,
  },
  {
    id: 'winwin',
    name: 'WinWin',
    enabled: false,
    siteUrl: 'https://www.winwin.co.il/',
    urls: [],
    itemPattern: '/RealEstate/|/realestate/|ad\\.aspx|Ad\\.aspx',
    maxPages: 1,
  },
  {
    id: 'homeless',
    name: 'הומלס',
    enabled: false,
    siteUrl: 'https://www.homeless.co.il/',
    urls: [],
    itemPattern: 'viewad|/ad/',
    maxPages: 1,
  },
];

// קישורי חיפוש ידניים (אתרים שלא ניתן לסרוק אוטומטית)
export function manualLinks(criteria) {
  const city = (criteria.cities && criteria.cities[0]) || (criteria.regions && criteria.regions[0]) || '';
  const q = encodeURIComponent(`מחסן להשכרה ${criteria.minSize || 80} מ"ר ${city}`);
  return [
    { name: 'פייסבוק מרקטפלייס', url: `https://www.facebook.com/marketplace/search/?query=${encodeURIComponent('מחסן להשכרה ' + city)}` },
    { name: 'קבוצות פייסבוק', url: `https://www.facebook.com/search/groups/?q=${encodeURIComponent('נדלן מסחרי להשכרה ' + city)}` },
    { name: 'חיפוש בגוגל', url: `https://www.google.com/search?q=${q}` },
    { name: 'WinWin', url: 'https://www.winwin.co.il/' },
    { name: 'הומלס', url: 'https://www.homeless.co.il/' },
    { name: 'יד2 – מסחרי', url: 'https://www.yad2.co.il/realestate/commercial' },
    { name: 'מדלן – מחסנים', url: 'https://www.madlan.co.il/commercial/storerooms-for-rent/ישראל' },
  ];
}
