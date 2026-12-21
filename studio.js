"use strict";

const APP_VERSION = "1.2.80";
const SCHEDULED_REPLACEMENTS_ENABLED = false;
const PLACEHOLDER_IMG = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" width="1920" height="1080" viewBox="0 0 1920 1080"><rect width="100%" height="100%" fill="#f4f6f8"/><text x="50%" y="50%" dominant-baseline="middle" text-anchor="middle" font-family="Arial,sans-serif" font-size="48" font-weight="bold" fill="#a0aab5">Please Upload Background Image</text></svg>'
);
const LOGO_PLACEHOLDER_IMG = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" width="150" height="45" viewBox="0 0 150 45"><rect width="100%" height="100%" fill="#0071ce"/><text x="50%" y="50%" dominant-baseline="middle" text-anchor="middle" font-family="Arial,sans-serif" font-size="18" font-weight="bold" fill="#ffffff">WaltonCast</text></svg>'
);
const EXPORT_SIZE = { width: 1920, height: 1080 };
const EXPORT_SCALE = 2; // 3840x2160 (4K UHD) crisp raster output
const EXPORT_JPEG_QUALITY = 0.98;
const ARC_LENGTH = Math.PI * 80;

/* ---------------- Early PWA Prompt Capture ---------------- */
let deferredPrompt = null;
window.addEventListener("beforeinstallprompt", e => {
  e.preventDefault();
  deferredPrompt = e;
  const banner = document.getElementById("installBanner");
  if (banner) banner.hidden = false;
});

/* ---------------- Config (single source of truth) ---------------- */

const METRICS = [
  { name: "On-Time Pick",    type: "percent",  goal: "98" },
  { name: "First-Time Pick", type: "percent",  goal: "94" },
  { name: "PreSub",          type: "percent",  goal: "97" },
  { name: "PostSub",         type: "percent",  goal: "99" },
  { name: "Scan Stage",      type: "percent",  goal: "95" },
  { name: "Quality Checks",  type: "percent",  goal: "100" },
  { name: "Wait Time",       type: "time",     goal: "5" },
  { name: "Sales WK",        type: "currency", goal: "", noGoalInput: true },
  { name: "Total Orders WK", type: "text",     goal: "", noGoalInput: true }
];

const DEPT_METRICS = [
  { name: "Schedule to Demand",   type: "percent" },
  { name: "Actual to Demand",     type: "percent" },
  { name: "Digital Turnover",     type: "percent" },
  { name: "Call-In Rate",         type: "percent" },
  { type: "placeholder" },
  { type: "placeholder" },
  { name: "Full Time Associates", type: "number", key: "ft" },
  { name: "Part Time Associates", type: "number", key: "pt" },
  { name: "Total Headcount",      type: "number", key: "total", computed: true }
];

const ASSOC_GROUPS = [
  { key: "pickers",    title: "Top Pickers",    valueLabel: "Total Picks",     count: 10, required: 5 },
  { key: "dispensers", title: "Top Dispensers", valueLabel: "Total Dispenses", count: 10, required: 5 },
  { key: "stagers",    title: "Top Stagers",    valueLabel: "Total Stages",    count: 2,  required: 2 },
  { key: "preppers",   title: "Top Preppers",   valueLabel: "Total Preps",     count: 2,  required: 2 }
];

const TITLE_THEMES = {
  none: Array.from({ length: 7 }, (_, i) => ({
    value: `images/title/title${i}.jpg`,
    label: `Background ${i + 1}`
  })),
  harvest: Array.from({ length: 5 }, (_, i) => ({
    value: `images/title/harvest/harvesttitle${i + 1}.jpg`,
    label: `Background ${i + 1}`
  })),
  christmas: Array.from({ length: 7 }, (_, i) => ({
    value: `images/title/christmas/titlechristmas${i + 1}.jpg`,
    label: `Background ${i + 1}`
  }))
};

const SHOUTOUT_THEMES = {
  none: Array.from({ length: 11 }, (_, i) => ({
    value: `images/so/so${i + 1}.jpg`,
    label: `Background ${i + 1}`
  })),
  harvest: Array.from({ length: 5 }, (_, i) => ({
    value: `images/so/harvest/harvestso${i + 1}.jpg`,
    label: `Background ${i + 1}`
  })),
  christmas: Array.from({ length: 8 }, (_, i) => ({
    value: `images/so/christmas/sochristmas${i + 1}.jpg`,
    label: `Background ${i + 1}`
  }))
};

const SHOUTOUT_SLOTS = [
  // Top row (Sat - Tue)
  { day: "Saturday",  text: { left: 6.9,  top: 27.6, width: 18.6, height: 14.3 }, badge: { left: 19.6, top: 42.3, width: 6.3, height: 6.0 } },
  { day: "Sunday",    text: { left: 29.4, top: 27.6, width: 19.3, height: 14.4 }, badge: { left: 43.1, top: 42.4, width: 6.3, height: 6.1 } },
  { day: "Monday",    text: { left: 52.3, top: 27.6, width: 19.2, height: 14.3 }, badge: { left: 65.8, top: 42.3, width: 6.3, height: 6.0 } },
  { day: "Tuesday",   text: { left: 75.0, top: 27.6, width: 19.2, height: 14.4 }, badge: { left: 88.6, top: 42.4, width: 6.3, height: 6.1 } },
  // Bottom row (Wed - Fri)
  { day: "Wednesday", text: { left: 19.2, top: 58.6, width: 19.0, height: 14.3 }, badge: { left: 32.7, top: 73.2, width: 6.3, height: 6.0 } },
  { day: "Thursday",  text: { left: 41.3, top: 58.6, width: 18.8, height: 14.3 }, badge: { left: 54.4, top: 73.2, width: 6.3, height: 6.1 } },
  { day: "Friday",    text: { left: 63.0, top: 58.6, width: 18.6, height: 14.3 }, badge: { left: 76.0, top: 73.2, width: 6.3, height: 6.0 } }
];

const VIEWS = {
  fulfillment: { container: "fulfillmentContainer", controls: "controls-fulfillment", file: "WaltonCast_Fulfillment_Metrics",   bg: "fulfillment-bg", img: "Fulfillment_metrics_and_goals_dashboard_1eb79344_2K.jpg" },
  department:  { container: "departmentContainer",  controls: "controls-department",  file: "WaltonCast_Department_Metrics",    bg: "department-bg",  img: "Rearranging_layout_elements_1b76f72c_2K (1).jpg" },
  associate:   { container: "associateContainer",   controls: "controls-associate",   file: "WaltonCast_Associate_Performance", bg: "associate-bg",   img: "associatedashb.jpg" },
  shoutouts:   { container: "shoutoutsContainer",   controls: "controls-shoutouts",   file: "WaltonCast_Customer_Shoutouts",    bg: "shoutouts-bg",   img: "588.jpg" }, // img is overridden dynamically
  title:       { container: "titleContainer",       controls: "controls-title",       file: "WaltonCast_Title_Slide",           bg: "title-bg",       img: TITLE_THEMES["none"][0].value } // img is overridden dynamically
};

/** Walmart facts live in their own database file, facts.json ({ "facts": ["...", ...] }).
 *  The short list below is only a fallback for when that file can't be loaded (offline, or opened from disk). */
const FACTS_URL = "facts.json";
let FACTS = ["Bananas are Walmart\u0027s top-selling grocery item, with well over a billion pounds sold each year.","Walmart is the largest private employer in the United States.","As of fiscal year 2025, Walmart employed about 2.1 million associates around the world.","As of fiscal year 2025, about 270 million customers and members shopped with Walmart each week.","As of fiscal year 2025, Walmart operated more than 10,750 stores and clubs in 19 countries.","Walmart\u0027s \"Everyday Low Prices\" promise is a core part of how the company has operated since Sam Walton\u0027s early days.","Walmart is headquartered in Bentonville, Arkansas, just a short drive from where Sam Walton opened his first store.","Walmart runs one of the largest private truck fleets in the United States.","Sam Walton\u0027s \"Ten Foot Rule\": whenever you come within ten feet of a customer, look them in the eye, greet them and ask if you can help.","In 1987 Walmart completed one of the largest private satellite communications systems in the country, connecting its stores to headquarters.","Walmart opened its first Neighborhood Market in 1998 and launched online shopping on Walmart.com in 2000.","Sam Walton was born on March 29, 1918, in Kingfisher, Oklahoma.","Sam Walton married Helen Robson on February 14, 1943.","In 1945, Sam Walton bought a Ben Franklin variety store franchise in Newport, Arkansas.","Sam Walton opened Walton\u0027s 5\u002610 on the Bentonville, Arkansas, town square in 1950.","The first Walmart Discount City opened on July 2, 1962, in Rogers, Arkansas.","Wal-Mart Stores, Inc. was incorporated on October 31, 1969.","Walmart\u0027s stock was first offered to the public on October 1, 1970.","Walmart stock began trading on the New York Stock Exchange in 1972.","Sam\u0027s Club opened its first location in 1983 in Midwest City, Oklahoma.","Walmart\u0027s first Supercenter opened in 1988 in Washington, Missouri.","Walmart\u0027s first international store opened in Mexico in 1991.","Walmart entered Canada in 1994 by acquiring 122 Woolco stores.","By 1995, Walmart had stores in all 50 U.S. states.","Walmart opened its first store in China, in Shenzhen, in 1996.","Walmart joined the Dow Jones Industrial Average in 1997.","Walmart entered the United Kingdom in 1999 by acquiring the Asda supermarket chain.","In 2002, Walmart ranked number one on the Fortune 500 for the first time.","President George H. W. Bush presented Sam Walton with the Presidential Medal of Freedom in March 1992.","Sam Walton\u0027s autobiography, Made in America, was published in 1992.","Walmart introduced its Spark symbol and dropped the hyphen from its name in 2008.","Walmart acquired Jet.com in 2016 for about $3.3 billion.","Walmart bought about 77% of India\u0027s Flipkart in 2018 for roughly $16 billion.","Wal-Mart Stores, Inc. officially became Walmart Inc. in February 2018.","The Walmart Museum in Bentonville is housed in Sam Walton\u0027s original Walton\u0027s 5\u002610 building, and admission is free.","The Walmart Museum\u0027s Spark Cafe is a vintage-style soda fountain that serves Sam Walton\u0027s favorite flavor, butter pecan.","Sam Walton\u0027s 1979 Ford F-150 pickup truck is on display at the Walmart Museum.","Walmart\u0027s four core values are Service to the Customer, Respect for the Individual, Strive for Excellence and Act with Integrity.","The Walmart cheer spells out W-A-L-M-A-R-T and ends with \"Who\u0027s number one? The customer! Always!\"","Sam Walton\u0027s Sundown Rule: take care of customer requests by sundown instead of putting them off.","Sam Walton\u0027s Rule 1 for building a business: commit to your business and believe in it more than anybody else.","Sam Walton\u0027s Rule 2: share your profits with all your associates and treat them as partners.","Sam Walton\u0027s Rule 3: motivate your partners, because money and ownership alone aren\u0027t enough.","Sam Walton\u0027s Rule 4: communicate everything you possibly can to your partners.","Sam Walton\u0027s Rule 5: appreciate everything your associates do for the business.","Sam Walton\u0027s Rule 6: celebrate your success and find some humor in your failures.","Sam Walton\u0027s Rule 7: listen to everyone in your company, especially the people on the front lines.","Sam Walton\u0027s Rule 8: exceed your customers\u0027 expectations.","Sam Walton\u0027s Rule 9: control your expenses better than your competition.","Sam Walton\u0027s Rule 10: swim upstream and ignore conventional wisdom.","In fiscal year 2025, Walmart\u0027s total revenue was about $681 billion.","Walmart\u0027s global eCommerce sales topped $100 billion for the first time in fiscal year 2024.","Roughly 90% of Americans live within 10 miles of a Walmart store.","In 2021, Walmart pledged to buy an additional $350 billion of U.S.-made products by 2031.","Walmart aims for zero emissions in its own global operations by 2040, without using carbon offsets.","Walmart\u0027s Project Gigaton reached its goal of avoiding 1 billion metric tons of emissions six years early.","Walmart announced its RFID tag requirement for top suppliers in 2003.","Walmart InHome, which delivers groceries into customers\u0027 homes, launched in 2019.","Walmart+ launched in September 2020 with free delivery from stores, fuel savings and Scan \u0026 Go.","Walmart started its $4 generic prescription program on September 22, 2006, in the Tampa, Florida, area.","By late November 2006, Walmart\u0027s $4 generic prescription program was available at all of its U.S. pharmacies.","Great Value, Walmart\u0027s largest private brand, launched in 1993.","Walmart stores have been closed on Thanksgiving Day since 2020.","Walmart entered Germany in 1997 by buying the Wertkauf hypermarket chain, and left the German market in 2006.","Walmart bought the video streaming service Vudu in 2010 and sold it to Fandango in 2020.","Walmart took a 51% controlling stake in South Africa\u0027s Massmart in 2011.","Massmart, Walmart\u0027s South African subsidiary, operates brands including Game and Makro.","Walmart bought the menswear brand Bonobos in 2017 for $310 million.","In 2021, Walmart sold a majority stake in Asda to the Issa brothers and TDR Capital.","Walmart acquired Chile\u0027s Lider supermarket chain, part of D\u0026S, in 2009.","Walmart de M\u00e9xico is Walmart\u0027s largest international market and one of the largest private employers in Mexico.","In Mexico, Walmart operates under banners including Bodega Aurrera, Walmart Supercenter and Sam\u0027s Club.","Walmart Canada operates about 400 stores.","Walmart\u0027s India business includes Flipkart and Best Price wholesale stores.","Walmart named its Ol\u0027 Roy dog food after Sam Walton\u0027s favorite bird-hunting dog, an English setter.","In 1984, Sam Walton danced the hula on Wall Street after Walmart met his pre-tax profit goal of 8%.","Sam Walton flew his own small plane to scout store locations and drop in on stores.","Sam Walton insisted on calling Walmart\u0027s employees \"associates\" to reflect a partnership.","Walmart\u0027s yellow Smiley mascot debuted in 1990 and returned to Walmart advertising in 2016.","Sam\u0027s Choice, a Walmart private brand named for Sam Walton, launched in 1991.","A typical Walmart Supercenter is about 178,000 square feet.","Walmart Pay, which lets shoppers pay by scanning a QR code in the Walmart app, launched in 2015.","Walmart\u0027s Fight Hunger. Spark Change. campaign has supported Feeding America food banks since 2014.","For fiscal year 2025, Walmart\u0027s global giving, including in-kind donations, was approximately $2 billion.","Walmart\u0027s Live Better U education benefit launched in September 2018.","Since July 2021, Live Better U has covered 100% of tuition and books for eligible associates.","Eligible Walmart associates facing emergencies such as disasters can apply for hardship grants that don\u0027t need to be repaid.","Walmart U.S. net sales were about $462.4 billion in fiscal year 2025.","Sam\u0027s Club U.S. net sales were about $90.2 billion in fiscal year 2025.","Walmart International net sales were about $121.9 billion in fiscal year 2025.","As of January 31, 2025, Walmart U.S. had 3,559 Supercenters.","As of January 31, 2025, Walmart U.S. operated 4,605 retail units.","Walmart has raised its dividend every year for more than 50 years, earning \"Dividend King\" status.","Walmart completed a 3-for-1 stock split in February 2024.","In December 2025, Walmart moved its stock listing from the NYSE to Nasdaq and kept the WMT ticker.","Walmart\u0027s store-based delivery network reaches more than 90% of U.S. households with same-day delivery.","Walmart partners with Zipline and Wing to deliver orders by drone from store locations.","Walmart launched Express Delivery, with orders arriving in about two hours, in 2020.","Sam\u0027s Club introduced its Member\u0027s Mark private brand in 1998.","As of fiscal year 2025, Sam\u0027s Club operated about 600 clubs in the United States and Puerto Rico.","Sam\u0027s Club was named after Walmart founder Sam Walton.","Sam\u0027s Club Scan \u0026 Go lets members skip the checkout line by scanning items and paying with their phones.","About 75% of Walmart\u0027s U.S. salaried store, club and supply chain managers started as hourly associates.","Walmart has about 1.6 million associates in the United States.","Walmart\u0027s Associate Stock Purchase Plan offers a 15% company match on the first $1,800 contributed each year.","Walmart matches associate 401(k) contributions dollar for dollar up to 6% of eligible pay.","Walmart associates get a 10% discount on general merchandise, fresh fruit and vegetables and most regularly priced items.","Walmart launched Project Gigaton in 2017 to avoid 1 billion metric tons of supply chain emissions by 2030.","Walmart operates about 4,600 pharmacies in the United States.","Walmart is the largest grocery retailer in the United States.","Walmart holds roughly one-fifth of the U.S. grocery market.","Walmart\u0027s new Bentonville home office campus began opening in 2025 and is designed for more than 15,000 associates.","The Walton family owns roughly 45% of Walmart\u0027s shares.","Helen Walton, Sam Walton\u0027s wife, passed away on April 19, 2007, at age 87.","Sam Walton passed away on April 5, 1992, at age 74.","In 1980, Walmart had 276 stores and reached $1 billion in annual sales.","In 1970, Walmart operated 38 stores.","The first Walmart opened at the corner of Walnut Street and 8th Street in Rogers, Arkansas.","Sam Walton moved to Bentonville after his Newport landlord refused to renew the store\u0027s lease.","Walmart\u0027s bettergoods food brand launched in 2024.","Walmart\u0027s onn. consumer electronics brand launched in 2019.","Marketside, Walmart\u0027s fresh prepared food brand, got its start in 2008.","Walmart works with Symbotic to bring robotic automation to its regional distribution centers.","Walmart\u0027s Alphabot robotic system powers Market Fulfillment Centers that help pick online grocery orders.","Sparky is Walmart\u0027s AI shopping assistant in the Walmart app.","Walmart Global Tech has engineering hubs in Bentonville, Silicon Valley, Bengaluru and Chennai.","Walmart has set a goal of powering its operations with 100% renewable energy by 2035.","Walmart aims to protect, manage or restore 50 million acres of land and 1 million square miles of ocean by 2030.","Walmart plans to build its own EV fast-charging network at thousands of Walmart and Sam\u0027s Club locations by 2030.","Spark Driver is Walmart\u0027s app for independent contractors who deliver orders from its stores.","Walmart+ includes free delivery from store on orders over $35 and free shipping with no order minimum.","In 2013, Walmart pledged to hire 100,000 U.S. military veterans.","Spark Good Round Up lets customers round their Walmart.com or Walmart app purchases up to the nearest dollar to donate to charity.","Walmart offers same-day pharmacy delivery.","Sam Walton graduated from the University of Missouri in 1940 with a degree in economics.","Sam Walton became the youngest Eagle Scout in Missouri history at the time.","Sam Walton started his retail career at a J.C. Penney store in Des Moines, Iowa, in 1940.","Sam Walton served in the U.S. Army Intelligence Corps during World War II.","Sam Walton bought his Newport store with $5,000 of his own savings and a $20,000 loan from his father-in-law.","Walmart\u0027s three Basic Beliefs are Respect for the Individual, Service to our Customers and Strive for Excellence.","Sam Walton brought the Walmart cheer home after seeing factory workers do a company cheer on a 1975 trip to Korea.","Walmart\u0027s Saturday morning meetings in Bentonville were a company tradition where managers reviewed results and shared ideas.","Texas has more Walmart stores than any other state.","The first Walmart Neighborhood Market opened on October 7, 1998, in Bentonville, Arkansas.","Walmart introduced the tagline \"Save money. Live better.\" in September 2007, replacing \"Always Low Prices. Always.\"","From 1992 to 2008, Walmart\u0027s logo used a star in place of the hyphen in its name.","Walmart began piloting Pickup Towers in stores in late 2016.","A Walmart Neighborhood Market is about 40,000 square feet.","Walmart Supercenters combine general merchandise and a full grocery department under one roof.","Walmart Neighborhood Markets focus on groceries, with fresh produce, meat, bakery, deli and a pharmacy."];

async function loadFacts() {
  try {
    const res = await fetch(`${FACTS_URL}?v=${APP_VERSION}&t=${Date.now()}`, { cache: "no-store" });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    const list = (Array.isArray(data) ? data : data.facts || [])
      .filter(f => typeof f === "string" && f.trim());
    if (!list.length) throw new Error("no facts in file");
    FACTS = list;
    factDeck = [];
  } catch (err) {
    console.warn(`Could not load ${FACTS_URL}; using the built-in fallback facts.`, err);
  }
}
let factDeck = [];
function nextFact() {
  if (!factDeck.length) {
    factDeck = FACTS.filter(f => f !== state.title.fact);
    for (let i = factDeck.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [factDeck[i], factDeck[j]] = [factDeck[j], factDeck[i]];
    }
  }
  return factDeck.pop() ?? FACTS[0];
}

/* ---------------- State ---------------- */

const state = {
  week: "",
  fyDate: "",
  fyStartYear: null, // null = current fiscal year
  title: {
    date: "",
    store: "1241",
    theme: "none",
    bg: TITLE_THEMES["none"][Math.floor(Math.random() * TITLE_THEMES["none"].length)].value,
    factTitle: "Fact of the Week",
    fact: "",
    factAuto: true
  },
  shoutoutsTheme: "none",
  shoutoutsBg: SHOUTOUT_THEMES["none"][Math.floor(Math.random() * SHOUTOUT_THEMES["none"].length)].value,
  dirty: false,
  perf:  METRICS.map(() => ""),
  goals: METRICS.map(m => m.goal),
  dept:  DEPT_METRICS.map(() => ""),
  assoc: Object.fromEntries(ASSOC_GROUPS.map(g => [
    g.key, Array.from({ length: g.count }, () => ({ name: "", value: "" }))
  ])),
  shoutouts: SHOUTOUT_SLOTS.map(() => ({ text: "", date: "", dateAuto: true }))
};
VIEWS.title.img = state.title.bg;
VIEWS.shoutouts.img = state.shoutoutsBg;

/* ---------------- Helpers ---------------- */

const $ = id => document.getElementById(id);

const escapeHtml = s => String(s).replace(/[&<>"']/g, c =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

function sanitizeNumber(raw) {
  const val = raw.replace(/[^0-9.]/g, "");
  const [head, ...rest] = val.split(".");
  return rest.length ? `${head}.${rest.join("")}` : val;
}

function parseValue(text, type) {
  if (type === "time") {
    const [mStr = "0", sStr = ""] = String(text).split(".");
    const mins = parseInt(mStr, 10) || 0;
    const secs = sStr ? Math.min(59, parseInt(sStr.slice(0, 2).padEnd(2, "0"), 10) || 0) : 0;
    return mins + secs / 60;
  }
  const m = /\d+(\.\d+)?/.exec(text);
  return m ? parseFloat(m[0]) : 0;
}

/** Formats a raw value for display; returns "" for empty input. */
function formatValue(type, text) {
  if (text === "") return "";
  switch (type) {
    case "percent":  return `${text}%`;
    case "currency": {
      const num = parseFloat(text);
      return isNaN(num) ? `$${text}` : `$${num.toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 2 })}`;
    }
    case "time": {
      const [mins = "0", rawSecs = "00"] = text.split(".");
      const secs = Math.min(59, parseInt(rawSecs.slice(0, 2).padEnd(2, "0"), 10) || 0);
      return `${mins || "0"} Min ${String(secs).padStart(2, "0")} Sec`;
    }
    default: {
      const num = parseFloat(text);
      return isNaN(num) ? text : num.toLocaleString('en-US');
    }
  }
}

function getColor(value, target, type) {
  const diff = type === "time" ? target - value : value - target; // positive = good
  if (diff >= 0) return "#1ae81a";
  if (diff >= -2) return "#ffc107";
  if (diff >= -4) return "#ff9800";
  return "#f44336";
}

function blobToDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(r.result);
    r.onerror = reject;
    r.readAsDataURL(blob);
  });
}

/** Loads an image as a data URL when served over HTTP(S) so html2canvas never taints the canvas. */
const choices=new Map(),jobs=new WeakMap();
let catalog=[],libraryActive=false,libraryUnsub=null;
function libraryRows(view){
  return catalog.flatMap(theme=>Object.entries(theme.images||{}).filter(([,item])=>item&&item.ready&&item.type===view)
    .map(([id,item])=>({key:theme.id+"/"+id,name:item.name||id,theme:theme.name||theme.id,banner:item.banner})));
}
const localFiles=new Map();
const legacyNames={none:"Legacy",harvest:"Harvest · Legacy",christmas:"Christmas · Legacy"};
function legacyKey(view){
  return view==="title"?state.title.theme:view==="shoutouts"?state.shoutoutsTheme:"none";
}
function legacyOptions(view){
  if(view==="title")return TITLE_THEMES;
  if(view==="shoutouts")return SHOUTOUT_THEMES;
  return {none:[{value:VIEWS[view].img,label:"Original background"}]};
}
function refreshBackgrounds(){
  const view=currentView(),theme=$("globalTheme"),select=$("globalBackground");
  const rows=libraryRows(view),shared=choices.get(view),local=localFiles.get(view);
  const legacy=legacyOptions(view),active=legacyKey(view);
  theme.replaceChildren(...Object.keys(legacy).map(k=>new Option(legacyNames[k],"legacy:"+k)));
  const available=new Map(rows.map(r=>[r.key.split("/")[0],r.theme]));
  if(available.size){
    const group=document.createElement("optgroup");
    group.label="Shared themes";
    for(const [id,name] of available)group.append(new Option(name,id));
    theme.append(group);
  }
  if(local){
    theme.add(new Option("Local file","local"));
    theme.value="local";
    select.replaceChildren(new Option(local,"local"));
  }else if(shared){
    theme.value=shared.split("/")[0];
    select.replaceChildren(...rows.filter(r=>r.key.startsWith(theme.value+"/")).map(r=>new Option(r.name,r.key)));
    select.value=shared;
  }else{
    theme.value="legacy:"+active;
    select.replaceChildren(...legacy[active].map(f=>new Option(f.label,f.value)));
    select.value=VIEWS[view].img;
  }
  showBackgroundStatus(view);
}
function pickLegacy(view,theme,path){
  localFiles.delete(view);
  if(view==="title"){state.title.theme=theme;state.title.bg=path}
  if(view==="shoutouts"){state.shoutoutsTheme=theme;state.shoutoutsBg=path}
  VIEWS[view].img=path;
  state.dirty=true;
  restoreLegacy(view);
  refreshBackgrounds();
}
$("globalTheme").onchange=()=>{
  const view=currentView(),id=$("globalTheme").value;
  if(id.startsWith("legacy:")){
    const k=id.slice(7),files=legacyOptions(view)[k];
    const path=k===legacyKey(view)?VIEWS[view].img:files[Math.floor(Math.random()*files.length)].value;
    pickLegacy(view,k,path);
  }else if(id!=="local"){
    const row=libraryRows(view).find(r=>r.key.startsWith(id+"/"));
    if(row)chooseBackground(row.key);
  }
};
$("globalBackground").onchange=()=>{
  const view=currentView(),path=$("globalBackground").value;
  if(choices.has(view))chooseBackground(path);
  else if(!localFiles.has(view))pickLegacy(view,legacyKey(view),path);
};
function stopLibrary(){
  libraryUnsub?.();
  libraryUnsub=null;
  libraryActive=false;
}
async function browseLibrary(){
  if(libraryActive)return;
  libraryActive=true;
  $("browseLibrary").disabled=true;
  try{
    const {db,fsMod}=await getFirebaseClients();
    libraryUnsub?.();
    libraryUnsub=fsMod.onSnapshot(fsMod.collection(db,"artifacts",SLIDESHOW_APP_ID,"public","data","backgroundThemes"),snap=>{
      catalog=snap.docs.map(d=>({...d.data(),id:d.id})).sort((a,b)=>(a.name||"").localeCompare(b.name||""));
      $("browseLibrary").hidden=true;
      for(const [type,key] of choices){
        if(!libraryRows(type).some(r=>r.key===key)){
          restoreLegacy(type);showToast("A background was removed. Legacy selection restored.");
        }
      }
      refreshBackgrounds();
    },libraryUnavailable);
  }catch{libraryUnavailable()}
}
function libraryUnavailable(){
  stopLibrary();
  $("browseLibrary").hidden=false;$("browseLibrary").disabled=false;
  // Legacy choices remain usable offline.
}
function restoreLegacy(view){
  cancelDownload($(VIEWS[view].bg));backgroundErrors.delete(view);
  choices.delete(view);
  const v=VIEWS[view];
  loadImage($(v.bg),v.img+"?v="+APP_VERSION);
  if(view==="title")renderTitle();
}
const backgroundErrors=new Map();
function cancelDownload(img){
  jobs.get(img)?.cancel?.();
}
function showBackgroundStatus(view){
  const message=backgroundErrors.get(view);
  $("backgroundHint").textContent=message||(choices.has(view)&&jobs.has($(VIEWS[view].bg))?"Loading background…":"");
  $("retryBackground").hidden=!message;
}
$("retryBackground").onclick=()=>{
  const key=choices.get(currentView());
  if(key)chooseBackground(key);
};
async function chooseBackground(key){
  const view=currentView(),img=$(VIEWS[view].bg);
  localFiles.delete(view);
  state.dirty=true;
  if(!key){restoreLegacy(view);refreshBackgrounds();return}
  cancelDownload(img);
  backgroundErrors.delete(view);
  const controller=new AbortController();
  const job={};
  jobs.set(img,job);choices.set(view,key);
  refreshBackgrounds();
  let timeout,delay;
  const deadline=new Promise((_,reject)=>{
    job.cancel=()=>{controller.abort();reject(new Error("cancelled"))};
    timeout=setTimeout(()=>reject(new Error("timeout")),20000);
  });
  async function decode(blob){
    if(blob.size>15*1024*1024)throw Error("size");
    const data=await blobToDataUrl(blob);
    const test=new Image();test.src=data;await test.decode();
    return data;
  }
  async function read(){
    const {storage,stMod}=await getFirebaseClients();
    const ref=stMod.ref(storage,"artifacts/"+SLIDESHOW_APP_ID+"/public/backgrounds/"+key);
    // Try the same Firebase download URL used for the admin thumbnails if the SDK stalls.
    const direct=async()=>{
      if(controller.signal.aborted)throw Error("cancelled");
      const url=await stMod.getDownloadURL(ref);
      const response=await fetch(url,{signal:controller.signal});
      if(!response.ok)throw Error("HTTP "+response.status);
      return decode(await response.blob());
    };
    let start;
    const backup=new Promise(resolve=>{
      start=resolve; delay=setTimeout(resolve,4000);
    }).then(direct);
    const primary=Promise.resolve().then(()=>stMod.getBlob(ref,15*1024*1024)).then(decode)
      .catch(e=>{start();throw e});
    return Promise.any([primary,backup]);
  }
  try{
    const data=await Promise.race([read(),deadline]);
    if(jobs.get(img)!==job)return;
    img.onerror=null;img.src=data;
    await Promise.race([img.decode(),deadline]);
    if(jobs.get(img)===job&&view==="title")renderTitle();
  }catch(error){
    if(jobs.get(img)!==job)return;
    const errors=error.errors||[error];
    let reason="Could not download the background. Check your connection and Storage CORS settings.";
    if(!navigator.onLine)reason="You’re offline. Reconnect to load this background.";
    else if(errors.some(e=>e.code==="storage/object-not-found"||e.message==="HTTP 404"))reason="File missing. Check the background in Control Center.";
    else if(errors.some(e=>e.code==="storage/unauthorized"||e.message==="HTTP 403"))reason="Access denied. Check Firebase Storage permissions.";
    else if(error.message==="timeout")reason="Background download timed out after 20 seconds.";
    backgroundErrors.set(view,reason+" Retry or choose another background.");
  }finally{
    clearTimeout(timeout);clearTimeout(delay);controller.abort();
    if(jobs.get(img)===job)jobs.delete(img);
    if(view===currentView())refreshBackgrounds();
  }
}
$("browseLibrary").onclick=browseLibrary;


async function loadImage(img, src, fallback = PLACEHOLDER_IMG) {
  cancelDownload(img);
  const job={};jobs.set(img,job);
  try{
  img.onerror = () => {
    img.onerror = null;
    img.removeAttribute("crossorigin");
    img.src = fallback;
  };
  if (location.protocol === "http:" || location.protocol === "https:") {
    try {
      const res = await fetch(src);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data=await blobToDataUrl(await res.blob());
      if(jobs.get(img)===job)img.src=data;
      return;
    } catch {
      if(jobs.get(img)!==job)return;
      img.crossOrigin = "anonymous";
    }
  }
  if(jobs.get(img)===job)img.src=src;
  }finally{if(jobs.get(img)===job)jobs.delete(img)}
}

/** Cache-busts the static images (needed since the page itself is cached by the PWA). */
function loadStaticImages() {
  const t = Date.now();
  const bust = src => `${src}?v=${APP_VERSION}&t=${t}`;
  loadImage($("toolbar-logo"), bust("waltoncast.svg"), LOGO_PLACEHOLDER_IMG);
  Object.entries(VIEWS).forEach(([key, v]) => {
    const imgPath = key === "title" ? state.title.bg : (key === "shoutouts" ? state.shoutoutsBg : v.img);
    loadImage($(v.bg), bust(imgPath), PLACEHOLDER_IMG);
  });
}

let toastTimeout;
function showToast(msg, type = "error") {
  const toast = $("toast");
  toast.textContent = msg;
  toast.classList.toggle("success", type === "success");
  toast.classList.add("show");
  clearTimeout(toastTimeout);
  toastTimeout = setTimeout(() => toast.classList.remove("show"), 3500);
}

function currentView() { return $("viewSelect").value; }

/* ---------------- Controls (built with DOM APIs, no inline handlers) ---------------- */

let fieldSeq = 0;
function createField({ label, type = "text", value = "", numeric = false, readOnly = false, id, onInput }) {
  const group = document.createElement("div");
  group.className = "control-group";

  const fieldId = id || `field-${++fieldSeq}`;
  const input = document.createElement("input");
  input.type = "text";
  if (numeric) input.inputMode = "decimal";
  input.id = fieldId;
  input.value = value;
  input.readOnly = readOnly;
  input.addEventListener("input", () => {
    if (numeric) input.value = sanitizeNumber(input.value);
    state.dirty = true;
    onInput(input.value);
  });

  let control = input;
  if (type === "percent" || type === "currency") {
    control = document.createElement("div");
    control.className = "input-wrapper" + (type === "currency" ? " has-prefix" : "");
    const sym = document.createElement("span");
    sym.className = type === "currency" ? "input-prefix" : "input-suffix";
    sym.textContent = type === "currency" ? "$" : "%";
    control.append(...(type === "currency" ? [sym, input] : [input, sym]));
  }

  const lab = document.createElement("label");
  lab.htmlFor = fieldId;
  lab.textContent = label;
  group.append(lab, control);
  return group;
}

function initControls() {
  METRICS.forEach((m, i) => {
    $("perfControls").append(createField({
      label: m.name, type: m.type, numeric: true, value: state.perf[i],
      onInput: v => { state.perf[i] = v; renderFulfillment(); }
    }));
    if (!m.noGoalInput) {
      $("goalControls").append(createField({
        label: m.name, type: m.type, numeric: true, value: state.goals[i],
        onInput: v => { state.goals[i] = v; renderFulfillment(); }
      }));
    }
  });

  DEPT_METRICS.forEach((d, i) => {
    if (d.type === "placeholder") return;
    $("deptControls").append(createField({
      label: d.name, type: d.type, numeric: true, readOnly: !!d.computed,
      id: `dept-input-${i}`, value: state.dept[i],
      onInput: v => { state.dept[i] = v; updateHeadcount(); renderDept(); }
    }));
  });

  ASSOC_GROUPS.forEach(g => {
    const box = $(`assoc-${g.key}-controls`);
    state.assoc[g.key].forEach((item, i) => {
      const optional = i >= g.required;
      const wrap = document.createElement("div");
      wrap.className = "control-group";

      const lab = document.createElement("label");
      lab.textContent = `#${i + 1}${optional ? " (Optional)" : ""}`;

      const stack = document.createElement("div");
      stack.className = "stack";
      const name = document.createElement("input");
      name.type = "text";
      name.placeholder = "Associate's Name";
      name.setAttribute("aria-label", `${g.title} #${i + 1} name`);
      const val = document.createElement("input");
      val.type = "text";
      val.inputMode = "decimal";
      val.placeholder = g.valueLabel;
      val.setAttribute("aria-label", `${g.title} #${i + 1} ${g.valueLabel}`);

      name.addEventListener("input", () => {
        state.dirty = true;
        item.name = name.value;
        renderAssoc();
      });
      val.addEventListener("input", () => {
        state.dirty = true;
        const clean = sanitizeNumber(val.value);
        val.value = clean;
        item.value = clean;
        renderAssoc();
      });
      stack.append(name, val);
      wrap.append(lab, stack);
      box.append(wrap);
    });
  });
}

function initTitleControls() {
  if (!state.title.fact) state.title.fact = nextFact();

  const storeInput = $("title-store-input");
  storeInput.value = state.title.store;
  storeInput.addEventListener("input", () => {
    state.dirty = true;
    state.title.store = storeInput.value;
    renderTitle();
  });

  const box = $("factControls");
  box.append(createField({ label: "Fact Title", id: "fact-title-input", value: state.title.factTitle,
    onInput: v => { state.title.factTitle = v; renderTitle(); } }));

  const group = document.createElement("div");
  group.className = "control-group";
  const lab = document.createElement("label");
  lab.htmlFor = "fact-input";
  lab.textContent = "Fact (type your own, or tap the button for a random fact)";
  const ta = document.createElement("textarea");
  ta.id = "fact-input";
  ta.rows = 4;
  ta.value = state.title.fact;
  ta.addEventListener("input", () => {
    state.dirty = true;
    state.title.fact = ta.value;
    state.title.factAuto = false; // user typed their own fact; don't replace it automatically
    renderTitle();
  });
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "secondary-btn";
  btn.textContent = "🔄 New random fact";
  btn.addEventListener("click", () => setFact(nextFact()));
  group.append(lab, ta, btn);
  box.append(group);
}

function setFact(text) {
  state.title.fact = text;
  state.title.factAuto = true;
  state.dirty = true;
  $("fact-input").value = text;
  renderTitle();
}

function initShoutoutsControls() {
  const box = $("shoutoutsControls");
  state.shoutouts.forEach((item, i) => {
    const slot = SHOUTOUT_SLOTS[i];
    const card = document.createElement("div");
    card.className = "shoutout-card";

    const head = document.createElement("div");
    head.className = "shoutout-card-head";

    const lab = document.createElement("label");
    lab.htmlFor = `shoutout-text-${i}`;
    lab.textContent = `Bubble ${i + 1} (${slot.day})`;

    const dateInput = document.createElement("input");
    dateInput.type = "text";
    dateInput.id = `shoutout-date-${i}`;
    dateInput.placeholder = "M/D";
    dateInput.setAttribute("aria-label", `Bubble ${i + 1} (${slot.day}) date`);
    dateInput.value = item.date;
    dateInput.addEventListener("input", () => {
      state.dirty = true;
      item.date = dateInput.value;
      item.dateAuto = false;
      renderShoutouts();
    });

    head.append(lab, dateInput);

    const ta = document.createElement("textarea");
    ta.id = `shoutout-text-${i}`;
    ta.rows = 3;
    ta.placeholder = "Enter customer survey comment...";
    ta.value = item.text;
    ta.addEventListener("input", () => {
      state.dirty = true;
      item.text = ta.value;
      renderShoutouts();
    });

    card.append(head, ta);
    box.append(card);
  });
}

function updateHeadcount() {
  const ftIdx = DEPT_METRICS.findIndex(d => d.key === "ft");
  const ptIdx = DEPT_METRICS.findIndex(d => d.key === "pt");
  const totalIdx = DEPT_METRICS.findIndex(d => d.key === "total");
  const ft = state.dept[ftIdx], pt = state.dept[ptIdx];
  const total = ft === "" && pt === "" ? "" : String((parseInt(ft, 10) || 0) + (parseInt(pt, 10) || 0));
  state.dept[totalIdx] = total;
  $(`dept-input-${totalIdx}`).value = total;
}

/* ---------------- Rendering ---------------- */

function gaugeSvg(text, color, fillPercent) {
  const offset = ARC_LENGTH * (1 - fillPercent / 100);
  
  return `
    <svg viewBox="0 0 200 130" xmlns="http://www.w3.org/2000/svg">
      <path d="M 20 110 A 80 80 0 0 1 180 110" fill="none" stroke="#e2e2e2" stroke-width="25"/>
      <path d="M 20 110 A 80 80 0 0 1 180 110" fill="none" stroke="${color}" stroke-width="25"
            stroke-dasharray="${ARC_LENGTH}" stroke-dashoffset="${offset}"/>
      <text x="100" y="85" dominant-baseline="middle" text-anchor="middle" font-weight="bold"
            font-size="35" font-family="Arial, sans-serif" fill="#000">${escapeHtml(text)}</text>
    </svg>`;
}

function textSvg(text, type, color) {
  // Center all plain text (Wait Time, Sales, Total Orders) at exactly y=65 for perfect row alignment
  const y = 65; 
  const fill = type === "time" ? color : "#000";
  const fSize = type === "time" ? 24 : 35;
  
  return `
    <svg viewBox="0 0 200 130" xmlns="http://www.w3.org/2000/svg">
      <text x="100" y="${y}" font-family="Arial, sans-serif" font-size="${fSize}" font-weight="bold"
            fill="${fill}" text-anchor="middle" dominant-baseline="middle">${escapeHtml(text)}</text>
    </svg>`;
}

function metricSvg(type, text, color, fillPercent) {
  return type === "percent" ? gaugeSvg(text, color, fillPercent) : textSvg(text, type, color);
}

function renderFulfillment() {
  const left = $("leftGrid"), right = $("rightGrid");
  left.replaceChildren();
  right.replaceChildren();

  METRICS.forEach((m, i) => {
    const raw = state.perf[i];
    const goalRaw = state.goals[i];

    // Performance side: stay neutral (no color) until a value is entered.
    const value = parseValue(raw, m.type);
    const color = raw === "" ? "#e2e2e2" : getColor(value, parseValue(goalRaw, m.type), m.type);
    const fill = raw === "" ? 0 : Math.min(Math.max(value, 0), 100);
    const lCell = document.createElement("div");
    lCell.className = "graph-cell";
    lCell.innerHTML = metricSvg(m.type, formatValue(m.type, raw), color, fill);
    left.append(lCell);

    // Goal side
    const rCell = document.createElement("div");
    rCell.className = "graph-cell";
    if (goalRaw !== "") {
      rCell.innerHTML = metricSvg(m.type, formatValue(m.type, goalRaw), "#1ae81a", 100);
    }
    right.append(rCell);
  });
}

function renderDept() {
  const grid = $("deptGrid");
  grid.replaceChildren();
  DEPT_METRICS.forEach((d, i) => {
    const card = document.createElement("div");
    if (d.type === "placeholder") {
      card.style.visibility = "hidden";
    } else {
      card.className = "dept-card";
      card.innerHTML = `
        <div class="dept-card-title">${escapeHtml(d.name)}</div>
        <div class="dept-card-value">${escapeHtml(formatValue(d.type, state.dept[i]))}</div>`;
    }
    grid.append(card);
  });
}

function renderTitle() {
  const { date, store, factTitle, fact, theme } = state.title;
  const parts = [date.trim(), store.trim() ? `Store ${store.trim()}` : ""].filter(Boolean);
  
  const span = $("titleBannerText");
  span.textContent = parts.join(" | ");
  
  // Match banner text color to the active Title Slide theme
  const themeColors = {
    harvest: "#4a2800",
    christmas: "#8b0000"
  };
  const banner=choices.has("title")?libraryRows("title").find(r=>r.key===choices.get("title"))?.banner:theme;
  span.style.color = themeColors[banner] || "#1456a6";

  $("factTitle").textContent = factTitle;
  $("factText").textContent = fact;
  fitTitleSlide();
}

function fitBinary(el, min, max, fits) {
  el.style.fontSize = `${max}em`;
  if (fits()) return;
  let lo = min, hi = max;
  for (let i = 0; i < 8; i++) {
    const mid = (lo + hi) / 2;
    el.style.fontSize = `${mid.toFixed(3)}em`;
    if (fits()) lo = mid;
    else hi = mid;
  }
  el.style.fontSize = `${lo.toFixed(2)}em`;
}

/** Shrinks the banner text / fact text until they fit their boxes. */
function fitTitleSlide() {
  if ($("titleContainer").hidden) return;
  const span = $("titleBannerText"), banner = $("titleBanner");
  fitBinary(span, 1.2, 3.7, () => span.offsetWidth <= banner.clientWidth * 0.92);
  const txt = $("factText");
  fitBinary(txt, 1.0, 2.3, () => txt.scrollHeight <= txt.clientHeight + 1);
}

function renderAssoc() {
  ASSOC_GROUPS.forEach(g => {
    const rows = state.assoc[g.key].map(a => {
      const cleanVal = sanitizeNumber(a.value);
      const displayVal = cleanVal === "" ? a.value : formatValue("number", cleanVal);
      return `
      <div class="assoc-row">
        <span class="assoc-name">${escapeHtml(a.name)}</span>
        <span class="assoc-val">${escapeHtml(displayVal)}</span>
      </div>`;
    }).join("");
    $(`assoc-${g.key}`).innerHTML = `
      <div class="assoc-box-title">${g.title}</div>
      <div class="assoc-list">${rows}</div>`;
  });
}

function renderShoutouts() {
  const overlay = $("shoutoutsOverlay");
  if (!overlay) return;
  overlay.replaceChildren();

  SHOUTOUT_SLOTS.forEach((slot, i) => {
    const item = state.shoutouts[i];

    const textDiv = document.createElement("div");
    textDiv.className = "shoutout-text";
    Object.assign(textDiv.style, {
      left: `${slot.text.left}%`,
      top: `${slot.text.top}%`,
      width: `${slot.text.width}%`,
      height: `${slot.text.height}%`
    });
    textDiv.textContent = item.text;
    overlay.append(textDiv);

    const badgeDiv = document.createElement("div");
    badgeDiv.className = "shoutout-badge";
    Object.assign(badgeDiv.style, {
      left: `${slot.badge.left}%`,
      top: `${slot.badge.top}%`,
      width: `${slot.badge.width}%`,
      height: `${slot.badge.height}%`
    });
    badgeDiv.textContent = item.date;
    overlay.append(badgeDiv);
  });

  fitShoutouts();
}

/** Dynamically scales each speech bubble's font size to maximize readability while fitting long surveys. */
function fitShoutouts() {
  const container = $("shoutoutsContainer");
  if (!container || container.hidden) return;

  container.querySelectorAll(".shoutout-text").forEach(el => {
    if (!el.textContent.trim()) return;
    fitBinary(el, 0.55, 1.95, () => el.scrollHeight <= el.clientHeight + 1 && el.scrollWidth <= el.clientWidth + 1);
  });

  container.querySelectorAll(".shoutout-badge").forEach(el => {
    if (!el.textContent.trim()) return;
    fitBinary(el, 1.35, 2.05, () => el.scrollWidth <= el.clientWidth);
  });
}

/* ---------------- Week / FY date ---------------- */

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** Saturday on or before Feb 1 of the given calendar year = first day of that fiscal year's week 1. */
function fyStartDate(startYear) {
  const feb1 = new Date(startYear, 1, 1);
  return new Date(startYear, 1, 1 - ((feb1.getDay() + 1) % 7));
}

/** Calendar year in which the fiscal year containing `today` started. */
function currentFYStartYear(today = new Date()) {
  const y = today.getFullYear();
  const midnight = new Date(y, today.getMonth(), today.getDate());
  return midnight < fyStartDate(y) ? y - 1 : y;
}

const fyCodeFor = startYear => `FY${String((startYear + 1) % 100).padStart(2, "0")}`;

/** 52 or 53, depending on when the next fiscal year starts. */
function weeksInFY(startYear) {
  return Math.round((fyStartDate(startYear + 1) - fyStartDate(startYear)) / 604800000);
}

function fyWeekRange(startYear, num) {
  const s = fyStartDate(startYear);
  const start = new Date(s.getFullYear(), s.getMonth(), s.getDate() + (num - 1) * 7);
  const end = new Date(start.getFullYear(), start.getMonth(), start.getDate() + 6);
  return { start, end };
}

const fmtMD = d => `${MONTHS[d.getMonth()]} ${d.getDate()}`;

/** Returns e.g. "FY27 (Feb 1 - Feb 7)". Weeks run Saturday–Friday; week 1 is the week containing Feb 1. */
function getWalmartFYWeek(weekNum, startYear = currentFYStartYear()) {
  const num = parseInt(weekNum, 10);
  if (!(num >= 1 && num <= weeksInFY(startYear))) return "";
  const { start, end } = fyWeekRange(startYear, num);
  return `${fyCodeFor(startYear)} (${fmtMD(start)} - ${fmtMD(end)})`;
}

/** Fills the Title Slide date banner from the selected week, e.g. "10-31 – 11-6". Still editable afterwards. */
function syncTitleDate() {
  const num = parseInt(state.week, 10);
  const yr = state.fyStartYear ?? currentFYStartYear();
  if (!(num >= 1 && num <= weeksInFY(yr))) {
    state.title.date = "";
  } else {
    const { start, end } = fyWeekRange(yr, num);
    const f = d => `${d.getMonth() + 1}-${d.getDate()}`;
    state.title.date = `${f(start)} – ${f(end)}`;
  }
  syncFyDateInput();
  syncShoutoutDates();
  renderTitle();
}

function syncShoutoutDates() {
  const num = parseInt(state.week, 10);
  const yr = state.fyStartYear ?? currentFYStartYear();
  const validWeek = num >= 1 && num <= weeksInFY(yr);
  const weekStart = validWeek ? fyWeekRange(yr, num).start : null;

  state.shoutouts.forEach((item, i) => {
    if (item.dateAuto) {
      let dayStr = "";
      if (weekStart) {
        const d = new Date(weekStart.getFullYear(), weekStart.getMonth(), weekStart.getDate() + i);
        dayStr = `${d.getMonth() + 1}/${d.getDate()}`;
      }
      item.date = dayStr;
      const input = $(`shoutout-date-${i}`);
      if (input) input.value = dayStr;
    }
  });
  renderShoutouts();
}

function syncFyDateInput() {
  $("fyDateInput").value = currentView() === "title" ? state.title.date : state.fyDate;
}

/** The most recently completed fiscal week (the week before the current one), rolling back a fiscal year if needed. */
function lastFiscalWeek(today = new Date()) {
  let year = currentFYStartYear(today);
  const midnight = new Date(today.getFullYear(), today.getMonth(), today.getDate());
  const days = Math.round((midnight - fyStartDate(year)) / 86400000);
  let week = Math.floor(days / 7); // current week number is floor(days/7)+1, so last week is floor(days/7)
  if (week < 1) {
    year -= 1;
    week = weeksInFY(year);
  }
  return { year, week };
}

/** Sets week number + FY date together (used by the calendar picker). */
function setWeek(num, startYear) {
  state.week = String(num);
  state.fyDate = getWalmartFYWeek(num, startYear);
  state.fyStartYear = startYear;
  state.dirty = true;
  $("weekInput").value = state.week;
  renderWeekDisplay();
  syncTitleDate();
}

/* ---------------- FY calendar picker ---------------- */

const calendar = { year: null };

function renderCalendar() {
  const popup = $("calPopup");
  const year = calendar.year;
  const total = weeksInFY(year);
  const now = new Date();
  const selectedYear = state.fyStartYear ?? currentFYStartYear();

  // In the current fiscal year, list: last week, this week, upcoming weeks, then older past weeks (oldest first, so the newest past week is last).
  let order = Array.from({ length: total }, (_, i) => i + 1);
  const curWeek = order.find(n => {
    const { start, end } = fyWeekRange(year, n);
    return now >= start && now < new Date(end.getFullYear(), end.getMonth(), end.getDate() + 1);
  });
  if (curWeek) {
    const head = [curWeek - 1, curWeek].filter(n => n >= 1);
    const upcoming = order.filter(n => n > curWeek);
    const older = order.filter(n => n < curWeek - 1);
    order = [...head, ...upcoming, ...older];
  }

  popup.innerHTML = `
    <div class="cal-head">
      <button type="button" data-nav="-1" aria-label="Previous fiscal year">‹</button>
      <span>${fyCodeFor(year)} · ${total} weeks</span>
      <button type="button" data-nav="1" aria-label="Next fiscal year">›</button>
    </div>
    <div class="cal-grid">
      ${order.map(n => {
        const { start, end } = fyWeekRange(year, n);
        const classes = ["cal-week"];
        if (n === curWeek) classes.push("today");
        if (String(n) === state.week && year === selectedYear) classes.push("selected");
        return `<button type="button" class="${classes.join(" ")}" data-week="${n}">Wk ${n}<small>${fmtMD(start)} - ${fmtMD(end)}</small></button>`;
      }).join("")}
    </div>`;
}

function toggleCalendar(open) {
  const popup = $("calPopup");
  const show = open ?? popup.hidden;
  if (show) {
    calendar.year = state.fyStartYear ?? currentFYStartYear();
    renderCalendar();
  }
  popup.hidden = !show;
  $("calBtn").setAttribute("aria-expanded", String(show));
}

function initCalendar() {
  $("calBtn").addEventListener("click", e => { e.stopPropagation(); toggleCalendar(); });
  $("calPopup").addEventListener("click", e => {
    e.stopPropagation();
    const nav = e.target.closest("[data-nav]");
    if (nav) {
      calendar.year += Number(nav.dataset.nav);
      renderCalendar();
      return;
    }
    const wk = e.target.closest("[data-week]");
    if (wk) {
      setWeek(Number(wk.dataset.week), calendar.year);
      toggleCalendar(false);
    }
  });
  document.addEventListener("click", () => toggleCalendar(false));
  document.addEventListener("keydown", e => { if (e.key === "Escape") toggleCalendar(false); });
}


function renderWeekDisplay() {
  const html = state.week
    ? `<span class="week-main">Week ${escapeHtml(state.week)}</span>` +
      (state.fyDate ? `<span class="fy-date-sub">${escapeHtml(state.fyDate)}</span>` : "")
    : "";
  document.querySelectorAll(".week-display").forEach(el => { el.innerHTML = html; });
}

/* ---------------- View switching / layout ---------------- */

function updateContainerFonts() {
  document.querySelectorAll("[data-view-container]").forEach(c => {
    if (!c.hidden) c.style.fontSize = `${c.offsetWidth / 100}px`;
  });
  fitTitleSlide();
  fitShoutouts();
}

function toggleView() {
  const view = currentView();
  const isTitle = view === "title";

  
  Object.entries(VIEWS).forEach(([key, v]) => {
    $(v.container).hidden = key !== view;
    $(v.controls).hidden = key !== view;
  });
  
  $("titleStoreRow").hidden = !isTitle;
  refreshBackgrounds();
  
  syncFyDateInput();
  renderLastPushInfo(view);
  updateContainerFonts();
}

/* ---------------- Export ---------------- */

/** Returns an error message, or "" if the active view is ready to export. */
function validateExport(view) {
  if(backgroundErrors.has(view))return "Retry the background or select another before exporting.";
  if(jobs.has($(VIEWS[view].bg)))return "Wait for the background to finish loading.";
  if (view !== "title" && view !== "shoutouts" && $("weekInput").value.trim() === "") return "Please enter a Week Number before exporting.";

  if (view === "title") {
    const t = state.title;
    if (!t.date.trim() || !t.store.trim() || !t.fact.trim()) return "Please fill in the FY Date, Store Number and Fact.";
  } else if (view === "shoutouts") {
    const hasAny = state.shoutouts.some(s => s.text.trim() !== "");
    if (!hasAny) return "Please enter at least one Customer Shoutout before exporting.";
  } else if (view === "fulfillment") {
    const goalsNeeded = METRICS.map((m, i) => (m.noGoalInput ? "x" : state.goals[i]));
    if ([...state.perf, ...goalsNeeded].some(v => v.trim() === "")) return "Please fill in all Fulfillment Metrics & Goals.";
  } else if (view === "department") {
    const missing = DEPT_METRICS.some((d, i) => d.type !== "placeholder" && state.dept[i].trim() === "");
    if (missing) return "Please fill in all Department Metrics.";
  } else {
    const incomplete = ASSOC_GROUPS.some(g =>
      state.assoc[g.key].slice(0, g.required).some(a => a.name.trim() === "" || a.value.trim() === ""));
    if (incomplete) return "Please fill in all Required Top Performers (Top 5 for Pickers/Dispensers, and all Stagers/Preppers).";
  }
  return "";
}

function sanitizeFilenamePart(str) {
  return str
    .replace(/[()]/g, "")
    .replace(/[\/\\:*?"<>|]/g, "")
    .trim()
    .replace(/\s*[–-]\s*/g, "-")
    .replace(/([A-Za-z]+)\s+(\d+)/g, "$1$2")
    .replace(/\s+/g, "_");
}

function buildExportName(view) {
  let suffix = "";
  if (view === "title") {
    const storeClean = sanitizeFilenamePart(state.title.store);
    const dateClean = sanitizeFilenamePart(state.title.date);
    if (storeClean) suffix += `_Store${storeClean}`;
    if (dateClean) suffix += `_${dateClean}`;
  } else {
    if (state.week) suffix += `_WK${state.week}`;
    const clean = sanitizeFilenamePart(state.fyDate);
    if (clean) suffix += `_${clean}`;
  }
  return `${VIEWS[view].file}${suffix}.jpg`;
}

async function renderSlideCanvas(view) {
  const container = $(VIEWS[view].container);
  const saved = container.getAttribute("style") || "";
  try {
    // Temporarily pin the slide to native 1920x1080 and render at 2x (3840x2160 4K) for sharp text, gauges, and 2K/4K backgrounds.
    const { width, height } = EXPORT_SIZE;
    Object.assign(container.style, {
      width: `${width}px`, maxWidth: `${width}px`, minWidth: `${width}px`,
      height: `${height}px`, minHeight: `${height}px`, aspectRatio: "auto"
    });
    updateContainerFonts();
    if (document.fonts && document.fonts.ready) {
      await document.fonts.ready.catch(() => {});
    }
    await new Promise(r => setTimeout(r, 150));

    const canvas = await html2canvas(container, {
      scale: EXPORT_SCALE,
      useCORS: true,
      allowTaint: false,
      backgroundColor: "#ffffff",
      width,
      height,
      windowWidth: width,
      windowHeight: height,
      imageTimeout: 0,
      logging: false,
      onclone: clonedDoc => {
        const clonedEl = clonedDoc.getElementById(VIEWS[view].container);
        if (clonedEl) {
          clonedEl.style.width = `${width}px`;
          clonedEl.style.height = `${height}px`;
          clonedEl.style.maxWidth = "none";
          clonedEl.style.margin = "0";
          clonedEl.style.boxShadow = "none";
        }
      }
    });
    return canvas;
  } finally {
    // Always restore layout, even if html2canvas throws.
    container.setAttribute("style", saved);
    updateContainerFonts();
  }
}

async function exportGraphic() {
  const view = currentView();
  const error = validateExport(view);
  if (error) return showToast(error);

  const btn = $("exportBtn");
  btn.disabled = true;

  try {
    const canvas = await renderSlideCanvas(view);
    const link = document.createElement("a");
    link.download = buildExportName(view);
    link.href = canvas.toDataURL("image/jpeg", EXPORT_JPEG_QUALITY);
    link.click();
  } catch (err) {
    console.error(err);
    const msg = err && err.name === "SecurityError"
      ? "Browser blocked local image export. Re-select the background image using the file picker at the bottom."
      : "Export failed. Please try again.";
    showToast(msg);
  } finally {
    btn.disabled = false;
  }
}

/* ---------------- Live Slideshow (Firebase opdslide) ---------------- */

const SLIDESHOW_FIREBASE_CONFIG = WaltonCast.FIREBASE_CONFIG;
const SLIDESHOW_APP_ID = WaltonCast.APP_ID;
const DEFAULT_ROOM_CODE = "";
const SLIDESHOW_STORAGE_KEYS = {
  room: "sm_slideshow_room",
  remember: "sm_slideshow_remember",
  lastPush: "sm_slideshow_last_push"
};
try { localStorage.removeItem("sm_slideshow_pass"); } catch {}
const SLIDE_EXPORT_MAP = {
  fulfillment: { docId: "slide_fulfillment", fileName: "WaltonCast_Fulfillment_Metrics.jpg" },
  department:  { docId: "slide_department",  fileName: "WaltonCast_Department_Metrics.jpg" },
  associate:   { docId: "slide_associate",   fileName: "WaltonCast_Associate_Performance.jpg" },
  shoutouts:   { docId: "slide_shoutouts",   fileName: "WaltonCast_Customer_Shoutouts.jpg" },
  title:       { docId: "slide_title",       fileName: "WaltonCast_Title_Slide.jpg" }
};


function rememberedLogin(){
  try {return localStorage.getItem("sm_room_login_v3")==="1" && localStorage.getItem("sm_slideshow_remember")==="1";}
  catch{return false;}
}
function tabRoom(){
  try{return normalizeRoomCode(sessionStorage.getItem("sm_tab_room_v3"));}catch{return "";}
}
function commitLogin(room,remember){
  localStorage.removeItem("opdslide_last_room");
  localStorage.removeItem("sm_slideshow_pass");
  if(remember){
    sessionStorage.removeItem("sm_tab_room_v3");
    localStorage.setItem("sm_slideshow_room",room);
  }else{
    localStorage.removeItem("sm_slideshow_room");
    if(room)sessionStorage.setItem("sm_tab_room_v3",room);
    else sessionStorage.removeItem("sm_tab_room_v3");
  }
  localStorage.setItem("sm_slideshow_remember",remember?"1":"0");
  localStorage.setItem("sm_room_login_v3",remember?"1":"0");
}
const roomClients=new Map();
function roomClient(remember){
  if(!roomClients.has(remember)){
    const app=appMod.initializeApp(SLIDESHOW_FIREBASE_CONFIG,remember?"room-remember-v3":"room-tab-v3");
    const auth=authMod.initializeAuth(app,{persistence:remember?authMod.browserLocalPersistence:authMod.browserSessionPersistence});
    roomClients.set(remember,{app,auth});
  }
  return roomClients.get(remember);
}

async function signIntoRoom(room,password,remember){
  const {app,auth}=roomClient(remember);
  await auth.authStateReady();
  if(!auth.currentUser)await authMod.signInAnonymously(auth);
  const res=await fnMod.httpsCallable(fnMod.getFunctions(app),"unlockRoom")({roomCode:room,password});
  if(!res.data?.ok)throw new Error("Room authentication failed.");
  if(remember!==rememberedLogin()){
    const previous=roomClient(!remember).auth;
    await previous.authStateReady();
    if(previous.currentUser) await previous.signOut();
  }
  commitLogin(room,remember);
  // The browser controls whether to offer saving or updating this login.
  try {
    if(window.isSecureContext && window.PasswordCredential && navigator.credentials?.store){
      const credential=new PasswordCredential({id:room,password});
      await navigator.credentials.store(credential);
    }
  } catch (error) { console.info("Browser password saving unavailable",error.name); }
  return res;
}

let appMod,authMod,fsMod,stMod,fnMod,modulesReady;
async function loginRoom(room,password){
  const box=$("slideshowRemember");
  if(box.disabled)throw new Error("A sign-in change is already in progress.");
  box.disabled=true;
  try {
    await loadRoomModules();
    const seq=verifyConnSeq;
    const result=await signIntoRoom(room,password,box.checked);
    if(seq===verifyConnSeq && room===getActiveRoomCode())editingRoom=false;
    return result;
  }finally{ box.disabled=false; }
}


async function loadRoomModules(){
  const ver = "11.6.1";
  [appMod, authMod, fsMod, stMod, fnMod] = await (modulesReady ??= Promise.all([
    import(`https://www.gstatic.com/firebasejs/${ver}/firebase-app.js`),
    import(`https://www.gstatic.com/firebasejs/${ver}/firebase-auth.js`),
    import(`https://www.gstatic.com/firebasejs/${ver}/firebase-firestore.js`),
    import(`https://www.gstatic.com/firebasejs/${ver}/firebase-storage.js`),
    import(`https://www.gstatic.com/firebasejs/${ver}/firebase-functions.js`)
  ]).catch(err => { modulesReady = null; throw err; }));
}
async function getFirebaseClients(){
  await loadRoomModules();
  const {app,auth}=roomClient(rememberedLogin());
  await auth.authStateReady();
  if (!auth.currentUser) {
    await authMod.signInAnonymously(auth);
  }
  return {
    auth,
    db: fsMod.getFirestore(app),
    storage: stMod.getStorage(app),
    functions: fnMod.getFunctions(app),
    fsMod,
    stMod,
    fnMod
  };

}

function normalizeRoomCode(raw) {
  return String(raw || "").trim().toUpperCase().replace(/[^A-Z0-9_-]/g, "");
}

function setSlideshowStatus(msg, stateType = "") {
  const el = $("slideshowStatus");
  if (!el) return;
  el.textContent = msg;
  el.className = "slideshow-status" + (stateType ? ` ${stateType}` : "");
}

function getActiveRoomCode() {
  const el = $("slideshowRoomInput");
  const clean = normalizeRoomCode(el ? el.value : "");
  return clean || DEFAULT_ROOM_CODE;
}

let editingRoom=false;
let verifiedConnection = { room: "", unlocked: false };
let verifyConnSeq = 0;
let roomSessionUnsub = null;
const authChannel = ("BroadcastChannel" in window) ? new BroadcastChannel("opdslide_room_auth") : null;

function broadcastRoomAuth(roomCode, unlocked) {
  const payload = { roomCode, unlocked, ts: Date.now() };
  try {
    if (authChannel) authChannel.postMessage(payload);
    localStorage.setItem("opdslide_auth_sync", JSON.stringify(payload));
        localStorage.removeItem("opdslide_auth_sync");
  } catch {}
}

let signedAccount=null;
function updateSlideshowUI() {
  const rawRoom = normalizeRoomCode($("slideshowRoomInput").value);
  const room = rawRoom || DEFAULT_ROOM_CODE;
  const valid = !!(navigator.onLine && rawRoom && verifiedConnection.room===rawRoom &&
    verifiedConnection.unlocked && verifiedConnection.expiresAt>Date.now());
  $("studioLogin").hidden=valid;
  $("studioEditor").hidden=!valid;
  $("studioUsername").textContent=valid?(signedAccount?.username||room):"";
  $("studioUsername").nextElementSibling.textContent=signedAccount?.username?room+" · "+signedAccount.role:"Room Admin";
  if(valid){
    sessionStart.finish();
    $("slideshowPassInput").value="";
    $("slideshowPassInput").type="password";
    $("togglePassBtn").textContent="Show";
    $("togglePassBtn").setAttribute("aria-label","Show password");
    renderLastPushInfo();
    updateContainerFonts();
    browseLibrary();
  }
}

let phase="disconnected", watchId=0, expiryTimer,checkTimer;
function connectionState(next,room="",expiresAt=0){
  clearTimeout(expiryTimer);
  clearTimeout(checkTimer);
  phase=next;
  document.querySelector('.cast-nav a[href^="display"]').href=next==="ready"?"display.html?room="+encodeURIComponent(room):"display.html";
  verifiedConnection={room,unlocked:next==="ready",expiresAt};
  updateSlideshowUI();
  if(next==="ready"){
    function expire(){
      const left=expiresAt-Date.now();
      if(left>0){expiryTimer=setTimeout(expire,Math.min(left,86400000));return}
      connectionState("expired");
      setSlideshowStatus("Session expired. Enter your room password to reconnect.","err");
    }
    expire();
  }
  if(next==="checking"){
    checkTimer=setTimeout(()=>{
      connectionState("disconnected");
      setSlideshowStatus("Firebase has not confirmed the session. Waiting for a connection.","err");
    },15000);
  }
}
function stopSessionWatch(){
  watchId++;
  stopLibrary();
  roomSessionUnsub?.();
  roomSessionUnsub=null;
}
async function watchSharedRoomSession(roomCode){
  if(editingRoom)return;
  stopSessionWatch();
  const id=watchId,room=normalizeRoomCode(roomCode);
  const current=()=>id===watchId&&getActiveRoomCode()===room;
  if(!room||!navigator.onLine){connectionState("disconnected");return}
  connectionState("checking");
  setSlideshowStatus("Verifying room session…");
  function failed(){
    if(!current())return;
    connectionState("disconnected");
    sessionStart.problem();
    setSlideshowStatus("Could not verify the room session. Please reconnect.","err");
  }
  try{
    const {auth,db,fsMod}=await getFirebaseClients();
    if(!current())return;
    const ref=fsMod.doc(db,"artifacts",SLIDESHOW_APP_ID,"public","data","rooms",room,"adminSessions",auth.currentUser.uid);
    roomSessionUnsub=fsMod.onSnapshot(ref,{includeMetadataChanges:true},snap=>{
      if(!current()||!navigator.onLine)return;
      if(snap.metadata.fromCache||snap.metadata.hasPendingWrites){
        connectionState("checking");
        setSlideshowStatus("Reconnecting to Firebase…");
        return;
      }
      const expiresAt=snap.exists()?snap.data().expiresAt:0;
      if(!Number.isFinite(expiresAt)||expiresAt<=Date.now()){
        sessionStart.finish();
        connectionState(expiresAt?"expired":"disconnected");
        setSlideshowStatus((expiresAt?"Session expired. ":"")+"Sign in with your room password.",expiresAt?"err":"");
        return;
      }
      signedAccount=snap.data();
      if(signedAccount.username&&!signedAccount.rights?.includes("generate")){
        location.replace("display.html?room="+encodeURIComponent(room));return;
      }
      const changed=!verifiedConnection.unlocked;
      $("slideshowRemember").checked=rememberedLogin();
      connectionState("ready",room,expiresAt);
      if(changed){
        setSlideshowStatus("Connected to Room "+room+".","ok");
        syncLastPushFromFirestore();
      }
    },failed);
  }catch{failed()}
}
function refreshSession(){
  if(editingRoom)return;
  const room=getActiveRoomCode();
  if(room&&navigator.onLine)watchSharedRoomSession(room);
  else connectionState("disconnected");
}
window.addEventListener("offline",()=>{
  verifyConnSeq++;
  stopSessionWatch();
  connectionState("disconnected");
  setSlideshowStatus("Offline. Reconnecting when the network returns.","err");
});
window.addEventListener("online",refreshSession);
document.addEventListener("visibilitychange",()=>{
  if(!document.hidden && (!roomSessionUnsub || !verifiedConnection.unlocked || verifiedConnection.expiresAt<=Date.now()))refreshSession();
});
window.addEventListener("pageshow",e=>{if(e.persisted)refreshSession()});

async function verifySlideshowConnection() {
  const seq = ++verifyConnSeq;
  const rawRoom = normalizeRoomCode($("slideshowRoomInput").value);
  const pass = $("slideshowPassInput").value.trim();
  const connectBtn = $("connectSlideshowBtn");

  if (!rawRoom) {
    setSlideshowStatus("Enter a Slideshow Room Code first.", "err");
    showToast("Enter a Slideshow Room Code first.");
    $("slideshowRoomInput").focus();
    return;
  }
  if (!pass) {
    setSlideshowStatus(`Enter the password for Room ${rawRoom} first.`, "err");
    showToast(`Enter the password for Room ${rawRoom}.`);
    $("slideshowPassInput").focus();
    return;
  }

  if(!navigator.onLine){setSlideshowStatus("Offline. Connect to the internet first.","err");return}
  stopSessionWatch();
  connectionState("checking");
  const origLabel = connectBtn ? connectBtn.textContent : "Connect";
  if (connectBtn) {
    connectBtn.disabled = true;
    connectBtn.textContent = "Signing in…";
  }
  $("slideshowRoomInput").readOnly = $("slideshowPassInput").readOnly = true;
  setSlideshowStatus("Signing in…");

  try {
    $("slideshowRoomInput").value=rawRoom;
    const res = await loginRoom(rawRoom,pass);
    if (seq !== verifyConnSeq) return;

    if (res.data && res.data.ok) {
      $("slideshowPassInput").value = "";
      broadcastRoomAuth(rawRoom, true);
      await watchSharedRoomSession(rawRoom);
      return;
    }
    throw new Error("Room authentication failed.");
  } catch (err) {
    if (seq === verifyConnSeq) {
      const code = (err && err.code) || "";
      const rawMsg = (err && err.message) || "";
      let msg = "Could not connect. Check your room code and password.";
      if (code.includes("not-found") || rawMsg.includes("No Room Available")) {
        msg = "Incorrect room code or password.";
      } else if (code.includes("permission-denied") || rawMsg.includes("Incorrect Admin Password")) {
        msg = "Incorrect room code or password.";
      } else if (code.includes("resource-exhausted")) {
        msg = rawMsg || "Too many failed attempts. Try again later.";
      } else if (code) {
        msg = `Connection error (${code}).`;
      }
      connectionState("disconnected");
      setSlideshowStatus(msg, "err");
      showToast(msg);
    }
  } finally {
    if (connectBtn) {
      $("slideshowRoomInput").readOnly = $("slideshowPassInput").readOnly = false;
      connectBtn.disabled = false;
      connectBtn.textContent = origLabel;
    }
  }
}

async function disconnectSlideshowRoom() {
  const room=verifiedConnection.room;
  if(!room || !verifiedConnection.unlocked)return;
  const button=$("disconnectSlideshowBtn");
  button.disabled=true;
  button.textContent="Logging out…";
  verifyConnSeq++;
  stopSessionWatch();
  editingRoom=true;
  try {
    const {functions,fnMod,auth}=await getFirebaseClients();
    await fnMod.httpsCallable(functions,"lockRoom")({roomCode:room});
    commitLogin("",false);
    broadcastRoomAuth(room,false);
    await auth.signOut();
    location.reload();
  } catch {
    editingRoom=false;
    button.disabled=false;
    button.textContent="Log Out";
    watchSharedRoomSession(room);
    showToast("Could not confirm logout. Check your connection and retry.");
  }
}

function initSlideshowControls() {
  const roomInput = $("slideshowRoomInput");
  $("personalLogin").onclick=()=>{$("personalLogin").href="access.html?to=studio&room="+encodeURIComponent(roomInput.value)};
  const passInput = $("slideshowPassInput");
  const rememberBox = $("slideshowRemember");
  const toggleBtn = $("togglePassBtn");
  const connectBtn = $("connectSlideshowBtn");
  const disconnectBtn = $("disconnectSlideshowBtn");

  try {
    const rem = localStorage.getItem(SLIDESHOW_STORAGE_KEYS.remember);
    rememberBox.checked = rem === "1" && localStorage.getItem("sm_room_login_v3") === "1";
    if (rememberBox.checked) {
      const savedRoom = normalizeRoomCode(localStorage.getItem(SLIDESHOW_STORAGE_KEYS.room) || "");
      roomInput.value = savedRoom || DEFAULT_ROOM_CODE;
    } else {
      roomInput.value = tabRoom() || DEFAULT_ROOM_CODE;
    }
  } catch {
    roomInput.value = tabRoom() || DEFAULT_ROOM_CODE;
  }

  roomInput.addEventListener("input", () => {
    editingRoom=true;
    const pos = roomInput.selectionStart;
    roomInput.value = roomInput.value.toUpperCase().replace(/[^A-Z0-9_-]/g, "");
    try { roomInput.setSelectionRange(pos, pos); } catch {}
    verifyConnSeq++;
    stopSessionWatch();
    connectionState("disconnected");
    setSlideshowStatus("");
  });
  passInput.addEventListener("input",()=>setSlideshowStatus(""));

  $("slideshowLoginForm").addEventListener("submit", e => {
    e.preventDefault();
    if(!connectBtn.disabled) verifySlideshowConnection();
  });
  disconnectBtn.addEventListener("click", disconnectSlideshowRoom);
  toggleBtn.addEventListener("click", () => {
    const showing = passInput.type === "text";
    passInput.type = showing ? "password" : "text";
    toggleBtn.textContent = showing ? "Show" : "Hide";
    toggleBtn.setAttribute("aria-label",toggleBtn.textContent+" password");
  });

  // Sync login/logout immediately when display.html logs in or locks in another tab
  const handleExternalAuthSync = msg => {
    if (editingRoom || !msg || !msg.roomCode) return;
    const syncedRoom = normalizeRoomCode(msg.roomCode);
    const currentRoom = normalizeRoomCode(roomInput.value);
    if (msg.unlocked) {
      if (currentRoom === syncedRoom) {
        roomInput.value = syncedRoom;
        watchSharedRoomSession(syncedRoom);
      }
    } else if (currentRoom === syncedRoom) {
      connectionState("disconnected");
      setSlideshowStatus(`Room ${syncedRoom} was locked in another tab.`);
    }
  };

  if (authChannel) {
    authChannel.addEventListener("message", e => handleExternalAuthSync(e.data));
  }
  window.addEventListener("storage", e => {
    if (["sm_slideshow_remember", "sm_slideshow_room", "sm_room_login_v3"].includes(e.key)) {
      try {
        rememberBox.checked = localStorage.getItem("sm_slideshow_remember") === "1" && localStorage.getItem("sm_room_login_v3") === "1";
        if(e.key==="sm_room_login_v3" && roomInput.value)refreshSession();
        if (!editingRoom && rememberBox.checked && !roomInput.value) {
          roomInput.value = normalizeRoomCode(localStorage.getItem("sm_slideshow_room") || "");
          if (roomInput.value) watchSharedRoomSession(roomInput.value);
          updateSlideshowUI();
        }
      } catch {}
    }
    if (e.key === "opdslide_auth_sync" && e.newValue) {
      try { handleExternalAuthSync(JSON.parse(e.newValue)); } catch {}
    }
  });

  renderLastPushInfo();
  const initialRoom = normalizeRoomCode(roomInput.value);
  if(!navigator.onLine)setSlideshowStatus("Offline.","err");
  if (initialRoom) watchSharedRoomSession(initialRoom);
  else sessionStart.finish();
  $("sendSlideBtn").addEventListener("click", sendToSlideshow);
  updateSlideshowUI();
}

function formatPushTimestamp(ts) {
  const d = new Date(ts);
  if (isNaN(d.getTime())) return "";
  const datePart = d.toLocaleDateString([], { month: "short", day: "numeric", year: "numeric" });
  const timePart = d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  return `${datePart} at ${timePart}`;
}

function loadLastPushMap(room = getActiveRoomCode()) {
  try {
    const raw = localStorage.getItem(`${SLIDESHOW_STORAGE_KEYS.lastPush}_${room}`);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === "object" && !parsed.timestamp) return parsed;
    }
  } catch {}
  return {};
}

function renderLastPushInfo(view = currentView()) {
  const el = $("slideshowLastPush");
  if (!el) return;
  const room = getActiveRoomCode();
  const map = loadLastPushMap(room);
  const info = map[view];
  const hasPendingQueue = info?.queued && info.queued > Date.now();
  el.textContent = hasPendingQueue ? "Replacement requested for "+formatPushTimestamp(info.queued)+" · Check Display for status" : info?.timestamp ? "Last updated " + formatPushTimestamp(info.timestamp) : "Not sent yet";
  el.hidden = false;
}

function saveLastPushInfo(view, timestamp, label = "", room = getActiveRoomCode(), queued=0) {
  const map = loadLastPushMap(room);
  map[view] = { timestamp, label, queued };
  try {
    localStorage.setItem(`${SLIDESHOW_STORAGE_KEYS.lastPush}_${room}`, JSON.stringify(map));
  } catch {}
  renderLastPushInfo(currentView());
}

async function syncLastPushFromFirestore() {
  const room = getActiveRoomCode();
  try {
    const { db, fsMod } = await getFirebaseClients();
    const map = loadLastPushMap(room);
    const initial = {...map};
    const entries = Object.entries(SLIDE_EXPORT_MAP);

    await Promise.all(entries.map(async ([view, cfg]) => {
      try {
        const ref = fsMod.doc(db, "artifacts", SLIDESHOW_APP_ID, "public", "data", "rooms", room, "photos", cfg.docId);
        const snap = await fsMod.getDoc(ref);
        if (snap.exists()) {
          const data = Cast.effective(snap.data());
          const ts = Number(data.replacedAt||data.timestamp) || 0;
          if (ts > 0) {
            map[view] = { timestamp: ts, queued:data.replacement?.at||0, label: data.caption || data.fileName || "" };
          } else {
            delete map[view];
          }
        } else {
          delete map[view];
        }
      } catch {
        // Keep existing cached entry for this view on single-doc read failure
      }
    }));

    // Preserve a successful send that finished while the initial reads were pending.
    const latest = loadLastPushMap(room);
    for(const [view,info] of Object.entries(latest)){
      if(info && (info.timestamp!==initial[view]?.timestamp||info.queued!==initial[view]?.queued))map[view]=info;
    }
    try {
      localStorage.setItem(`${SLIDESHOW_STORAGE_KEYS.lastPush}_${room}`, JSON.stringify(map));
    } catch {}
    if (room === getActiveRoomCode()) renderLastPushInfo(currentView());
  } catch {
    // Keep cached localStorage map if offline
  }
}

function buildSlideCaption(view) {
  const labelMap = {
    fulfillment: "Fulfillment Metrics",
    department: "Department Metrics",
    associate: "Associate Performance",
    shoutouts: "Customer Shoutouts",
    title: "Title Slide"
  };
  const base = labelMap[view] || "WaltonCast Studio";
  if (view === "title") {
    const parts = [state.title.store.trim() ? `Store ${state.title.store.trim()}` : "", state.title.date.trim()].filter(Boolean);
    return parts.length ? `${base} — ${parts.join(" | ")}` : base;
  }
  return state.week ? `${base} — Week ${state.week}` : base;
}

function canvasToJpegBlob(canvas, quality = EXPORT_JPEG_QUALITY) {
  return new Promise((resolve, reject) => {
    canvas.toBlob(blob => {
      if (blob) resolve(blob);
      else reject(new Error("Could not encode slide image."));
    }, "image/jpeg", quality);
  });
}

function updateSendMode(){
  const enabled=SCHEDULED_REPLACEMENTS_ENABLED&&$("replaceMode").checked;
  $("replaceFields").hidden=!enabled;
  $("replaceZone").textContent="("+Intl.DateTimeFormat().resolvedOptions().timeZone+")";
  $("sendSlideBtn").textContent=enabled?"Schedule replacement":"Send to Slideshow";
}
$("replaceOptions").hidden=!SCHEDULED_REPLACEMENTS_ENABLED;
$("replaceMode").onchange=updateSendMode;
$("viewSelect").addEventListener("change",()=>{
  $("replaceMode").checked=false;
  $("replaceTime").value="";
  updateSendMode();
});

async function sendToSlideshow() {
  const scheduling=SCHEDULED_REPLACEMENTS_ENABLED&&$("replaceMode").checked;
  const replaceAt=scheduling?Date.parse($("replaceTime").value):0;
  if(scheduling&&!(replaceAt>Date.now()))return showToast("Choose a future replacement time.");
  const view = currentView();
  const validationErr = validateExport(view);
  if (validationErr) return showToast(validationErr);

  const room = getActiveRoomCode();
  if (!room) { showToast("Enter a Slideshow Room Code first."); $("slideshowRoomInput").focus(); return; }
  $("slideshowRoomInput").value = room;
  if (!navigator.onLine || verifiedConnection.room!==room || !verifiedConnection.unlocked || verifiedConnection.expiresAt<=Date.now()) {
    connectionState("expired");
    setSlideshowStatus("Sign in again to send your slide.","err");
    return;
  }

  const btn = $("sendSlideBtn");
  const exportBtn = $("exportBtn");
  $("replaceMode").disabled=$("replaceTime").disabled=$("viewSelect").disabled=true;
  $("disconnectSlideshowBtn").disabled=true;
  btn.disabled = true;
  exportBtn.disabled = true;
  btn.textContent = "Rendering Slide...";
  setSlideshowStatus(`Rendering ${buildSlideCaption(view)}...`);

  try {
    const canvas = await renderSlideCanvas(view);
    const blob = await canvasToJpegBlob(canvas, EXPORT_JPEG_QUALITY);

    btn.textContent = "Connecting...";
    const { auth, db, storage, functions, fsMod, stMod, fnMod } = await getFirebaseClients();
    const uid = auth.currentUser.uid;
    const st = await fnMod.httpsCallable(functions, "checkRoomStatus")({ roomCode: room });
    if(st.data?.canGenerate===false&&st.data.unlocked)throw Error("Studio access required.");
    if (!st.data?.unlocked) {
      if(room===getActiveRoomCode())connectionState("expired");
      throw new Error("Session expired.");
    }

    btn.textContent = "Uploading...";
    setSlideshowStatus(`Uploading to Room ${room}...`);

    const exportMeta = SLIDE_EXPORT_MAP[view] || { docId: `slide_${view}`, fileName: `${VIEWS[view].file}.jpg` };
    const photoDocRef = fsMod.doc(db, "artifacts", SLIDESHOW_APP_ID, "public", "data", "rooms", room, "photos", exportMeta.docId);
    const checked=(await fsMod.getDocFromServer(photoDocRef)).data();
    function validateSlot(data){
      if(!replaceAt && data?.trashed)
        throw Object.assign(new Error("This slide is in the Recycle Bin. Restore or permanently delete it in Display first."),{schedule:true});
      const problem=Cast.queueError(data,replaceAt);
      if(problem)throw Object.assign(new Error(problem),{schedule:true});
    }
    validateSlot(checked);
    const caption=buildSlideCaption(view);
    const fileId = `${crypto.randomUUID()}_${exportMeta.fileName}`;
    const storagePath = `artifacts/${SLIDESHOW_APP_ID}/public/rooms/${room}/${fileId}`;
    const publicationRef = fsMod.doc(db, "artifacts", SLIDESHOW_APP_ID, "public", "data", "rooms", room, "studioUploads", fileId);
    const storageRef = stMod.ref(storage, storagePath);

    await stMod.uploadBytes(storageRef, blob, {
      contentType: "image/jpeg",
      cacheControl: "no-cache, max-age=0",
      customMetadata: {
        uid,
        source: "slide-metrics",
        stagedStudio: "1",
        slideType: view
      }
    });

    const nowTs = Date.now();
    let awaitingReview=false;
    try {
      const downloadUrl = await stMod.getDownloadURL(storageRef);
      await fsMod.runTransaction(db, async tx=>{
        const raw=(await tx.get(photoDocRef)).data();
        validateSlot(raw);
        if(raw?.url!==checked?.url||raw?.replacement?.url!==checked?.replacement?.url)
          throw Object.assign(Error("Slide changed during upload. Check Display and try again."),{schedule:true});
        const current=Cast.effective(raw);
        awaitingReview=!!(st.data.review||current?.pending);
        if(replaceAt){
          tx.update(photoDocRef,{...Cast.promotion(raw),uid,
            replacement:{at:replaceAt,url:downloadUrl,storagePath,caption,pending:awaitingReview}});
        }else{
          tx.set(photoDocRef,{
            pending:awaitingReview,history:current?Cast.archive(current,nowTs):[],
            replacement:null,replacedAt:0,trashed:0,url:downloadUrl,storagePath,
            fileName:exportMeta.fileName,caption,uid,source:"slide-metrics",slideType:view,
            timestamp:nowTs,updatedAt:fsMod.serverTimestamp()
          },{merge:true});
        }
        tx.set(publicationRef,{uid,photoId:exportMeta.docId});
      });
    } catch (txErr) {
      await stMod.deleteObject(storageRef).catch(cleanupError=>{
        if(cleanupError.code!=="storage/object-not-found")
          console.warn("Studio upload cleanup did not complete:",cleanupError.code);
      });
      throw txErr;
    }
    if(replaceAt){
      $("replaceTime").value="";
      $("replaceMode").checked=false;
      updateSendMode();
      saveLastPushInfo(view,checked.replacement?.at||checked.replacedAt||checked.timestamp,caption,room,replaceAt);
      setSlideshowStatus("");
      showToast(awaitingReview?"Replacement queued for approval.":"Replacement scheduled.","success");
      return;
    }
    if(room===getActiveRoomCode()&&!verifiedConnection.unlocked)watchSharedRoomSession(room);

    saveLastPushInfo(view, nowTs, caption, room);
    setSlideshowStatus("");
    showToast(awaitingReview?"Sent for approval.":`Updated ${exportMeta.fileName} on Slideshow!`, "success");
  } catch (err) {
    console.error("Send to Slideshow error:", err);
    const code = (err && err.code) || "";
    const rawMsg = (err && err.message) || "";
    let msg = "Could not send slide. Check your connection and Firebase rules.";
    if(err.schedule)msg=rawMsg;
    else if (code.includes("not-found") || rawMsg.includes("No Room Available")) {
      msg = "No Room Available";
    } else if(rawMsg==="Session expired.") {
      msg = "Session expired. Sign in again.";
    } else if (code.includes("permission-denied") || rawMsg.includes("Incorrect Admin Password")) {
      msg = "Permission denied. Check your room access.";
    } else if (code.includes("resource-exhausted")) {
      msg = rawMsg || "Too many failed attempts. Try again later.";
    } else if (err && err.name === "SecurityError") {
      msg = "Browser blocked local image export. Re-select the background image at the bottom.";
    } else if (code) {
      msg = `Firebase error (${code}).`;
    }
    setSlideshowStatus(msg, "err");
    showToast(msg);
  } finally {
    $("replaceMode").disabled=$("replaceTime").disabled=$("viewSelect").disabled=false;
    updateSendMode();
    btn.disabled = false;
    $("disconnectSlideshowBtn").disabled=false;
    exportBtn.disabled = false;
  }
}

/* ---------------- Uploads, PWA, updates ---------------- */

async function renderFileTo16x9DataUrl(file) {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = reject;
      el.src = url;
    });
    if (img.decode) {
      try { await img.decode(); } catch {}
    }
    const natW = img.naturalWidth || 1920;
    const natH = img.naturalHeight || 1080;
    const targetRatio = 16 / 9;
    const srcRatio = natW / natH;

    // Preserve full source resolution (minimum 1920x1080 Full HD, up to 3840x2160 4K UHD)
    const outW = Math.max(1920, Math.min(3840, Math.round(srcRatio >= targetRatio ? natW : natH * targetRatio)));
    const outH = Math.round(outW / targetRatio);

    // Center-crop to exact 16:9 widescreen without stretching
    let sx = 0, sy = 0, sw = natW, sh = natH;
    if (Math.abs(srcRatio - targetRatio) > 0.002) {
      if (srcRatio > targetRatio) {
        sw = Math.round(natH * targetRatio);
        sx = Math.round((natW - sw) / 2);
      } else {
        sh = Math.round(natW / targetRatio);
        sy = Math.round((natH - sh) / 2);
      }
    }

    const canvas = document.createElement("canvas");
    canvas.width = outW;
    canvas.height = outH;
    const ctx = canvas.getContext("2d");
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, outW, outH);
    ctx.drawImage(img, sx, sy, sw, sh, 0, 0, outW, outH);
    return canvas.toDataURL("image/jpeg", EXPORT_JPEG_QUALITY);
  } finally {
    URL.revokeObjectURL(url);
  }
}

async function handleImageUpload(event) {
  const file = event.target.files[0];
  if (!file) return;
  try {
    const view=currentView(),img=$(VIEWS[view].bg);
    const dataUrl = await renderFileTo16x9DataUrl(file);
    cancelDownload(img);backgroundErrors.delete(view);
    jobs.delete(img);choices.delete(view);localFiles.set(view,file.name);img.src=dataUrl;
    if(view==="title")renderTitle();
    refreshBackgrounds();
  } catch (err) {
    console.error("Background image load error:", err);
    showToast("Could not load image. Please select a valid JPG, PNG, or WebP file.");
  } finally {
    event.target.value = "";
  }
}

function initPWA() {
  const banner = $("installBanner");
  if (deferredPrompt) banner.hidden = false;

  banner.addEventListener("click", async () => {
    if (!deferredPrompt) return;
    deferredPrompt.prompt();
    await deferredPrompt.userChoice;
    deferredPrompt = null;
    banner.hidden = true;
  });

  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.register("sw.js",{updateViaCache:"none"}).catch(err =>
      console.log("Service Worker registration failed (ensure sw.js exists):", err));
  }
}

/* ---------------- Init ---------------- */

function init() {
  loadStaticImages();
  initControls();
  initTitleControls();
  initShoutoutsControls();
  // Once facts.json arrives, swap the starting fact for one from it (unless the user already typed their own).
  loadFacts().then(() => {
    if (!state.title.factAuto) return;
    const wasDirty = state.dirty;
    setFact(nextFact());
    state.dirty = wasDirty;
  });
  renderFulfillment();
  renderDept();
  renderAssoc();
  renderTitle();
  renderShoutouts();

  // Default every slide to last week's dates (can still be changed via the calendar or by typing).
  const last = lastFiscalWeek();
  setWeek(last.week, last.year);
  state.dirty = false;

  toggleView();

  $("viewSelect").addEventListener("change", toggleView);
  $("exportBtn").addEventListener("click", exportGraphic);
  $("imageUpload").addEventListener("change", handleImageUpload);

  $("weekInput").addEventListener("input", e => {
    state.week = e.target.value.replace(/[^0-9]/g, "");
    e.target.value = state.week;
    state.fyStartYear = null;
    state.fyDate = state.week ? getWalmartFYWeek(state.week) : "";
    state.dirty = true;
    renderWeekDisplay();
    syncTitleDate();
  });
  $("fyDateInput").addEventListener("input", e => {
    state.dirty = true;
    if (currentView() === "title") {
      state.title.date = e.target.value;
      renderTitle();
    } else {
      state.fyDate = e.target.value;
      renderWeekDisplay();
    }
  });

  initSlideshowControls();
  initPWA();
  initCalendar();
  window.addEventListener("resize", updateContainerFonts);
}

init();
