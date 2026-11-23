// 빌드 결과(.next/server/app/**/*.html)의 모든 쪽을 읽어 검색·AI 노출 규칙을 확인한다.
// 사용: npm run build 다음에  node scripts/check-structured-data.mjs
//
// 확인하는 것
//  1) JSON-LD가 문법에 맞고(@context·@type 있음), 값에 null·빈 문자열·"undefined"가 없다
//  2) Offer에는 price(숫자)와 priceCurrency가 있다. 확정값이 없으면 Offer 자체가 없어야 한다(이 스크립트는 Offer 수를 보고한다)
//  3) FAQPage·BreadcrumbList·Article·Service·ItemList·TravelAgency·WebSite의 필수 칸
//  4) 쪽마다 <title>·description·canonical·og:image가 있고, 제목과 설명이 다른 쪽과 겹치지 않으며, 설명이 160자 이하
//  5) 숨긴 쪽은 noindex, 공개 쪽은 noindex가 아니다
//  6) 화면·JSON-LD 어디에도 초안 값(₩ 숫자)이나 "draft"가 없다(화면의 ₩ 숫자는 pricing.ts의 확정값만 허용)
//  7) 언어판(2026-11-16): <html lang>이 주소의 언어와 맞고, 번역된 공개 쪽에는 8개 언어 hreflang과 x-default가 있다
// 빌드 결과의 쪽 이름은 "<언어>/<주소>"다(영어 홈은 "en", 중국어 가격은 "zh/prices").
// 온라인 검증기(구글 리치 결과 테스트, validator.schema.org)는 공개 주소가 필요해서 배포 뒤에 돌린다.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const appDir = fileURLToPath(new URL("../.next/server/app/", import.meta.url));
const errors = [];
const fail = (page, message) => errors.push(`${page}: ${message}`);

function htmlFiles(dir) {
  return readdirSync(dir).flatMap((name) => {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) return htmlFiles(full);
    return name.endsWith(".html") ? [full] : [];
  });
}

const decode = (s) => s.replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#x27;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">");
const meta = (html, attr, name) => {
  const m = html.match(new RegExp(`<meta[^>]*${attr}="${name}"[^>]*content="([^"]*)"`, "i")) ?? html.match(new RegExp(`<meta[^>]*content="([^"]*)"[^>]*${attr}="${name}"`, "i"));
  return m ? decode(m[1]) : null;
};

function walk(node, visit, path = "$") {
  if (Array.isArray(node)) return node.forEach((child, i) => walk(child, visit, `${path}[${i}]`));
  if (node && typeof node === "object") {
    visit(node, path);
    for (const [key, value] of Object.entries(node)) walk(value, visit, `${path}.${key}`);
    return;
  }
  visit(node, path);
}

const need = (page, node, path, keys) => {
  for (const key of keys) if (node[key] === undefined) fail(page, `${node["@type"]} at ${path} is missing "${key}"`);
};

// 확정된 판매가(src/content/pricing.ts에서 status: "confirmed"인 priceKrw).
const pricingSource = readFileSync(fileURLToPath(new URL("../src/content/pricing.ts", import.meta.url)), "utf8");
const confirmedKrw = [...pricingSource.matchAll(/priceKrw:\s*(\d+),\s*status:\s*"confirmed"/g)].map((m) => Number(m[1]));

const titles = new Map();
const descriptions = new Map();
const typeCount = {};
let offerCount = 0;
let pageCount = 0;

// 숨긴 쪽(주소로는 열리지만 noindex). src/lib/routes.ts의 hiddenRoutes와 같아야 한다. 이 쪽들은 영어판만 있다.
// 약관 3종(terms·privacy·cancellation-policy)은 2026-11-17부터 값이 다 차서 공개하고 9개 언어로 낸다.
const hidden = new Set(["guide-tour", "join-as-guide"]);
// 9개 언어로 열려 있지만 noindex인 쪽: 테스트 결제 화면(src/lib/routes.ts의 unlistedRoutes, testMode가 true인 동안).
const paymentTestMode = /testMode:\s*true/.test(readFileSync(new URL("../src/lib/payment.ts", import.meta.url), "utf8"));
const unlisted = new Set(paymentTestMode ? ["pay"] : []);
const skip = new Set(["_not-found", "_global-error", "404", "500"]);
// 손님용 8개 언어. 한국어(ko)는 사장님 검토용이라 noindex이고 hreflang에 없다(src/i18n/config.ts의 reviewLangs).
const langTags = { en: "en", zh: "zh-Hans", ja: "ja", es: "es", id: "id", th: "th", tl: "tl", vi: "vi" };
const reviewTags = { ko: "ko" };
const langs = [...Object.keys(langTags), ...Object.keys(reviewTags)];

for (const file of htmlFiles(appDir)) {
  const page = relative(appDir, file).replace(/\\/g, "/").replace(/\.html$/, "");
  if (skip.has(page)) continue;
  const [lang, ...rest] = page.split("/");
  if (!langs.includes(lang)) continue;
  const base = rest.join("/") || "index";
  const html = readFileSync(file, "utf8");
  // 영어판만 있는 쪽을 다른 언어 주소로 미리 그린 결과는 404 쪽이다(englishOnly). 따로 확인할 것이 없다.
  if (hidden.has(base) && lang !== "en") {
    if (!/noindex/.test(meta(html, "name", "robots") ?? "")) fail(page, "English-only page in another language must be a noindex 404");
    continue;
  }
  pageCount += 1;

  // ── 언어
  const htmlLang = html.match(/<html[^>]*\slang="([^"]+)"/)?.[1];
  const review = lang in reviewTags;
  const wantLang = review ? reviewTags[lang] : langTags[lang];
  if (htmlLang !== wantLang) fail(page, `<html lang="${htmlLang}"> should be "${wantLang}"`);
  if (review) {
    if (!/noindex/.test(meta(html, "name", "robots") ?? "")) fail(page, "review-language page must be noindex");
    if (/<link[^>]*rel="alternate"[^>]*hrefLang=/i.test(html)) fail(page, "review-language page must not have hreflang links");
    continue;
  }
  if (!hidden.has(base) && !unlisted.has(base)) {
    const alternates = [...html.matchAll(/<link[^>]*rel="alternate"[^>]*hrefLang="([^"]+)"/gi)].map((m) => m[1]);
    for (const tag of [...Object.values(langTags), "x-default"]) {
      if (!alternates.includes(tag)) fail(page, `no hreflang alternate for ${tag}`);
    }
  }

  // ── 제목·설명·canonical·공유 그림
  const title = decode(html.match(/<title>([^<]*)<\/title>/)?.[1] ?? "");
  const description = meta(html, "name", "description");
  const canonical = html.match(/<link[^>]*rel="canonical"[^>]*href="([^"]*)"/)?.[1];
  const robots = meta(html, "name", "robots") ?? "";
  if (!title) fail(page, "no <title>");
  if (!description) fail(page, "no meta description");
  else if (description.length > 160) fail(page, `description is ${description.length} characters (max 160)`);
  if (!canonical) fail(page, "no canonical link");
  if (!meta(html, "property", "og:image")) fail(page, "no og:image");
  if (!meta(html, "property", "og:title")) fail(page, "no og:title");
  if (titles.has(title)) fail(page, `same <title> as ${titles.get(title)}`);
  titles.set(title, page);
  if (description) {
    if (descriptions.has(description)) fail(page, `same description as ${descriptions.get(description)}`);
    descriptions.set(description, page);
  }
  const noindex = /noindex/.test(robots);
  if ((hidden.has(base) || unlisted.has(base)) && !noindex) fail(page, "hidden page must be noindex");
  if (!hidden.has(base) && !unlisted.has(base) && noindex) fail(page, "public page is noindex");

  // ── 초안 값이 새어 나가지 않았는지(스크립트·스타일을 뺀 본문과 JSON-LD)
  const visible = html.replace(/<script(?![^>]*ld\+json)[\s\S]*?<\/script>/g, "").replace(/<style[\s\S]*?<\/style>/g, "");
  if (/draft rate/i.test(visible)) fail(page, 'the words "draft rate" are on the page');
  // 2026-11-16부터 네 칸이 확정값이다. 화면의 원화 숫자는 pricing.ts의 확정값(또는 그 배수: 구매 화면의 합계)만 허용한다.
  for (const m of visible.matchAll(/₩\s?([\d,]+)/g)) {
    const amount = Number(m[1].replace(/,/g, ""));
    if (!confirmedKrw.some((c) => amount % c === 0 && amount / c <= 14)) fail(page, `a won amount (₩${m[1]}) is not a confirmed price`);
  }

  // ── JSON-LD
  const blocks = [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)].map((m) => m[1]);
  if (blocks.length === 0) fail(page, "no JSON-LD");
  for (const block of blocks) {
    let data;
    try {
      data = JSON.parse(block);
    } catch (e) {
      fail(page, `JSON-LD does not parse: ${e.message}`);
      continue;
    }
    for (const item of Array.isArray(data) ? data : [data]) {
      if (item["@context"] !== "https://schema.org") fail(page, `JSON-LD ${item["@type"]} has no schema.org @context`);
      walk(item, (node, path) => {
        if (node === null) fail(page, `null value at ${path}`);
        if (node === "" || node === "undefined" || node === "null") fail(page, `empty value at ${path}`);
        if (typeof node === "string" && /draft (rate|price)/i.test(node)) fail(page, `a draft price is mentioned at ${path}`);
        if (!node || typeof node !== "object" || Array.isArray(node) || !node["@type"]) return;
        const type = node["@type"];
        typeCount[type] = (typeCount[type] ?? 0) + 1;
        if (type === "Offer") {
          offerCount += 1;
          need(page, node, path, ["price", "priceCurrency", "name"]);
          if (typeof node.price !== "number" || !(node.price > 0)) fail(page, `Offer price is not a positive number at ${path}`);
        }
        if (type === "FAQPage") {
          need(page, node, path, ["mainEntity"]);
          for (const q of node.mainEntity ?? []) {
            if (!q.name || !q.acceptedAnswer?.text) fail(page, `FAQ question without name or answer at ${path}`);
          }
        }
        if (type === "BreadcrumbList") {
          need(page, node, path, ["itemListElement"]);
          (node.itemListElement ?? []).forEach((el, i) => {
            if (el.position !== i + 1 || !el.name || !/^https?:\/\//.test(el.item ?? "")) fail(page, `breadcrumb item ${i + 1} is malformed`);
          });
        }
        if (type === "ItemList") {
          need(page, node, path, ["itemListElement"]);
          (node.itemListElement ?? []).forEach((el, i) => {
            if (el.position !== i + 1 || !el.name || !/^https?:\/\//.test(el.url ?? "")) fail(page, `list item ${i + 1} is malformed`);
          });
        }
        if (type === "Article") need(page, node, path, ["headline", "datePublished", "dateModified", "author", "publisher", "image"]);
        if (type === "Service") need(page, node, path, ["name", "description", "provider", "areaServed", "url"]);
        if (type === "TravelAgency" && node["@id"]) need(page, node, path, ["name", "url", "description"]);
        if (type === "WebSite") need(page, node, path, ["name", "url"]);
      });
    }
  }
}

console.log(`쪽 ${pageCount}개 확인. JSON-LD 종류: ${Object.entries(typeCount).map(([k, v]) => `${k} ${v}`).join(", ")}`);
console.log(`Offer(가격) ${offerCount}개 — 확정된 값이 없으면 0이어야 한다.`);
if (errors.length > 0) {
  console.error(`\n문제 ${errors.length}개:\n  ${errors.join("\n  ")}`);
  process.exit(1);
}
console.log("문제 없음.");
