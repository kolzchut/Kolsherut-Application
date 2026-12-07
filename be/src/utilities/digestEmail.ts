import vars from "../vars";
import {CardsSummary} from "./cardsSummary";

export type DigestErrorType = {
    errorType: string,
    count: number,
    firstAt: number,
    lastAt: number,
    paths: Map<string, number>
};

export type DigestData = {
    environment: string,
    windowStart: number,
    windowEnd: number,
    errors: Array<DigestErrorType>,
    errorsByHour: Array<number>,
    ssrDurationsMs: Array<number>,
    ssrFailures: number,
    notifications: Array<string>,
    // null when the cards could not be counted; the rest of the digest is still sent
    cards: CardsSummary | null
};

const TIME_ZONE = 'Asia/Jerusalem';
const TOP_PATHS = 3;
// Added and removed cards listed by name; beyond this only the count is shown
const MAX_LISTED_CARDS = 30;

// Plain-language meaning of the errors we see most, shown next to the raw error text
const KNOWN_ERRORS: Array<{ match: string, meaning: string }> = [
    {match: 'Navigation timeout of', meaning: 'עמוד שהוכן לבוט (SSR) לא נטען תוך 30 שניות'},
    {match: 'Request timed out', meaning: 'Elasticsearch לא ענה בזמן'},
];

const explainError = (errorType: string) =>
    KNOWN_ERRORS.find(({match}) => errorType.includes(match))?.meaning || '';

const escapeHtml = (text: string) => text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

const formatTime = (ms: number) => new Intl.DateTimeFormat('he-IL', {
    timeZone: TIME_ZONE, day: 'numeric', month: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false
}).format(new Date(ms));

const percentile = (values: Array<number>, p: number) => {
    if (!values.length) return 0;
    const sorted = [...values].sort((a, b) => a - b);
    return sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)];
};

const seconds = (ms: number) => `${(ms / 1000).toFixed(1)} שנ'`;

const topPaths = (paths: Map<string, number>) => [...paths.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, TOP_PATHS);

/** Returns the hour (0-23) in Israel time, used to bucket errors by hour of day. */
export const israelHour = (ms: number) =>
    parseInt(new Intl.DateTimeFormat('en-GB', {timeZone: TIME_ZONE, hour: '2-digit', hour12: false}).format(new Date(ms))) % 24;

/**
 * Turns a request URL into a short route for grouping: "/ssr/s/...?..." -> "/ssr/s", "/api/search?q=" -> "/api/search".
 * Returns "-" when there is no URL.
 */
export const routeOf = (url?: string) => {
    if (!url) return '-';
    const segments = url.split('?')[0].split('/').filter(Boolean);
    const depth = ['ssr', 'api'].includes(segments[0]) ? 2 : 1;
    return '/' + segments.slice(0, depth).join('/');
};

const ssrSummary = (data: DigestData) => {
    const total = data.ssrDurationsMs.length + data.ssrFailures;
    return {
        total,
        failures: data.ssrFailures,
        median: percentile(data.ssrDurationsMs, 50),
        p90: percentile(data.ssrDurationsMs, 90),
        slowest: data.ssrDurationsMs.length ? Math.max(...data.ssrDurationsMs) : 0,
    };
};

const signed = (n: number) => n > 0 ? `+${n.toLocaleString('en-US')}` : n < 0 ? `−${(-n).toLocaleString('en-US')}` : '0';

const number = (n: number) => n.toLocaleString('en-US');

const formatDate = (date: string) => {
    const [year, month, day] = date.split('-');
    return `${Number(day)}.${Number(month)}.${year.slice(2)}`;
};

const cardUrl = (id: string) => `${vars.serverSetups.canonicalOrigin}/p/card/c/${encodeURIComponent(id)}`;

export const buildDigestSubject = (data: DigestData) => {
    const errorTotal = data.errors.reduce((sum, {count}) => sum + count, 0);
    const notificationTotal = data.notifications.length;
    const cards = data.cards
        ? `${number(data.cards.total)} cards` + (data.cards.previousAt ? ` (+${data.cards.added.length} / −${data.cards.removed.length})` : '') + ', '
        : '';
    return `Kolsherut ${data.environment} - Daily digest: ${cards}${errorTotal} error${errorTotal === 1 ? '' : 's'}`
        + (notificationTotal ? `, ${notificationTotal} notification${notificationTotal === 1 ? '' : 's'}` : '');
};

const cardsText = (cards: CardsSummary | null) => {
    if (!cards) return ['כרטיסים: לא הצלחנו לספור הפעם (הפרטים בלוג של השרת)', ''];
    const lines = [`כרטיסים באתר: ${number(cards.total)}`];
    if (cards.previousAt) {
        lines.push(`מאז ${formatTime(cards.previousAt)}: נוספו ${cards.added.length}, הוסרו ${cards.removed.length}`);
        cards.added.slice(0, MAX_LISTED_CARDS).forEach(card => lines.push(`  + ${card.name} ${cardUrl(card.id)}`));
        cards.removed.slice(0, MAX_LISTED_CARDS).forEach(card => lines.push(`  - ${card.name} (${card.id})`));
    } else {
        lines.push('זו הספירה הראשונה, אז עוד אין למה להשוות.');
    }
    lines.push('', 'לפי קטגוריה:');
    cards.categories.forEach(row => lines.push(`  ${row.label}: ${number(row.count)}${row.change ? ` (${signed(row.change)})` : ''}`));
    if (cards.history.length) {
        lines.push('', 'ימים קודמים:');
        cards.history.forEach(day => lines.push(`  ${formatDate(day.date)}: ${number(day.total)}`));
    }
    lines.push('');
    return lines;
};

export const buildDigestText = (data: DigestData) => {
    const errorTotal = data.errors.reduce((sum, {count}) => sum + count, 0);
    const ssr = ssrSummary(data);
    const lines: Array<string> = [
        `כל שירות ${data.environment} - סיכום ${formatTime(data.windowStart)} עד ${formatTime(data.windowEnd)}`,
        '',
        ...cardsText(data.cards),
        `שגיאות: ${errorTotal} (${data.errors.length} סוגים)`,
        `עמודים שהוכנו לבוטים: ${ssr.total}, נכשלו: ${ssr.failures}, זמן חציוני: ${seconds(ssr.median)}, 90%: ${seconds(ssr.p90)}`,
        '',
    ];
    data.errors.forEach(e => {
        const meaning = explainError(e.errorType);
        lines.push(`${e.count} x ${e.errorType}${meaning ? ` (${meaning})` : ''}`);
        lines.push(`    ראשונה ${formatTime(e.firstAt)}, אחרונה ${formatTime(e.lastAt)}; נתיבים: ${topPaths(e.paths).map(([p, n]) => `${p} (${n})`).join(', ')}`);
    });
    if (data.notifications.length) {
        lines.push('', 'התראות:');
        data.notifications.forEach((item, index) => lines.push(`${index + 1}. ${item}`));
    }
    return lines.join('\n');
};

const CELL = 'padding:8px 10px;border-bottom:1px solid #e3e6ec;text-align:right;vertical-align:top;';
const HEAD = CELL + 'background:#f3f5f8;color:#5d6676;font-weight:600;font-size:13px;';
const NUM = CELL + 'font-weight:700;white-space:nowrap;';

const statTile = (value: string, label: string, color = '#1b2230') =>
    `<td style="padding:12px 14px;border:1px solid #e3e6ec;border-radius:8px;background:#ffffff;">`
    + `<div style="font-size:26px;font-weight:700;color:${color};line-height:1.2;">${value}</div>`
    + `<div style="font-size:13px;color:#5d6676;">${label}</div></td>`;

const hourRow = (errorsByHour: Array<number>) => {
    const max = Math.max(1, ...errorsByHour);
    const cells = errorsByHour.map((count, hour) => {
        // Darker cell = more errors in that hour
        const alpha = count ? (0.15 + 0.85 * count / max).toFixed(2) : '0';
        const color = count && count / max > 0.6 ? '#ffffff' : '#1b2230';
        return `<td style="padding:4px 0;text-align:center;font-size:12px;border:1px solid #e3e6ec;background:rgba(179,38,30,${alpha});color:${color};">`
            + `<div style="color:#5d6676;font-size:10px;">${hour}</div>${count || ''}</td>`;
    });
    return `<table dir="ltr" cellspacing="0" cellpadding="0" style="border-collapse:collapse;width:100%;table-layout:fixed;"><tr>${cells.join('')}</tr></table>`;
};

const H2 = 'font-size:16px;margin:18px 0 8px;';
const TABLE = 'border-collapse:collapse;width:100%;background:#ffffff;border:1px solid #e3e6ec;';
const changeColor = (n: number | null) => !n ? '#5d6676' : n > 0 ? '#1d7a4f' : '#b3261e';

const cardList = (title: string, cards: CardsSummary['added'], withLinks: boolean) => {
    if (!cards.length) return '';
    const items = cards.slice(0, MAX_LISTED_CARDS).map(card => {
        const name = escapeHtml(card.name || card.id);
        return `<li style="margin-bottom:3px;">${withLinks ? `<a href="${escapeHtml(cardUrl(card.id))}" style="color:#1b5fb4;">${name}</a>` : name}</li>`;
    }).join('');
    const more = cards.length > MAX_LISTED_CARDS ? `<li style="color:#5d6676;">ועוד ${number(cards.length - MAX_LISTED_CARDS)}</li>` : '';
    return `<h3 style="font-size:14px;margin:14px 0 6px;">${title} (${number(cards.length)})</h3><ul style="margin:0;padding-right:20px;">${items}${more}</ul>`;
};

const cardsHtml = (cards: CardsSummary | null) => {
    if (!cards) return `<h2 style="${H2}">כרטיסים באתר</h2><div style="color:#b3261e;">לא הצלחנו לספור את הכרטיסים הפעם. הפרטים בלוג של השרת.</div>`;
    const yesterday = cards.history[0];
    const dayChange = yesterday ? cards.total - yesterday.total : null;

    const tiles = cards.previousAt
        ? statTile(number(cards.total), 'כרטיסים באתר')
        + statTile(`+${number(cards.added.length)}`, 'נוספו', cards.added.length ? '#1d7a4f' : '#1b2230')
        + statTile(`−${number(cards.removed.length)}`, 'הוסרו', cards.removed.length ? '#b3261e' : '#1b2230')
        : statTile(number(cards.total), 'כרטיסים באתר');

    const categoryRows = cards.categories.map(row => `<tr><td style="${CELL}">${escapeHtml(row.label)}</td>`
        + `<td style="${NUM}">${number(row.count)}</td>`
        + `<td style="${NUM}color:${changeColor(row.change)};direction:ltr;">${row.change === null ? '' : signed(row.change)}</td></tr>`).join('');

    // Today first, then the saved days; each row's change is against the day below it
    const days = [{label: 'היום', total: cards.total}, ...cards.history.map(day => ({label: formatDate(day.date), total: day.total}))];
    const historyRows = days.map((day, index) => {
        const older = days[index + 1];
        const change = older ? day.total - older.total : null;
        return `<tr><td style="${CELL}">${day.label}</td><td style="${NUM}">${number(day.total)}</td>`
            + `<td style="${NUM}color:${changeColor(change)};direction:ltr;">${change === null ? '' : signed(change)}</td></tr>`;
    }).join('');

    return `<h2 style="${H2}">כרטיסים באתר</h2>
<div style="color:#5d6676;margin-bottom:6px;">${cards.previousAt
        ? `שינויים מאז ${formatTime(cards.previousAt)}${dayChange !== null ? `; מול יום קודם: <span style="direction:ltr;">${signed(dayChange)}</span>` : ''}`
        : 'זו הספירה הראשונה, אז עוד אין למה להשוות. מחר יופיעו כאן כרטיסים שנוספו והוסרו.'}</div>
<table cellspacing="8" cellpadding="0" style="width:100%;border-collapse:separate;margin:0 -8px 4px;"><tr>${tiles}</tr></table>
${cardList('נוספו', cards.added, true)}
${cardList('הוסרו', cards.removed, false)}
<h3 style="font-size:14px;margin:14px 0 6px;">לפי קטגוריה</h3>
<table cellspacing="0" cellpadding="0" style="${TABLE}">
<tr><th style="${HEAD}">קטגוריה</th><th style="${HEAD}">כרטיסים</th><th style="${HEAD}">שינוי מיום קודם</th></tr>
${categoryRows}
</table>
<h3 style="font-size:14px;margin:14px 0 6px;">לאורך זמן</h3>
<table cellspacing="0" cellpadding="0" style="${TABLE}">
<tr><th style="${HEAD}">יום</th><th style="${HEAD}">כרטיסים</th><th style="${HEAD}">שינוי</th></tr>
${historyRows}
</table>`;
};

export const buildDigestHtml = (data: DigestData) => {
    const errorTotal = data.errors.reduce((sum, {count}) => sum + count, 0);
    const ssr = ssrSummary(data);
    const ssrFailRate = ssr.total ? `${(100 * ssr.failures / ssr.total).toFixed(1)}%` : '0%';

    const errorRows = data.errors.map(e => {
        const meaning = explainError(e.errorType);
        const paths = topPaths(e.paths).map(([p, n]) => `<code>${escapeHtml(p)}</code> (${n})`).join('<br>');
        return `<tr>`
            + `<td style="${CELL}">${meaning ? `<div style="font-weight:600;">${meaning}</div>` : ''}`
            + `<div style="font-family:Consolas,monospace;font-size:12px;color:#5d6676;direction:ltr;text-align:left;">${escapeHtml(e.errorType)}</div></td>`
            + `<td style="${NUM}">${e.count}</td>`
            + `<td style="${NUM}">${Math.round(100 * e.count / errorTotal)}%</td>`
            + `<td style="${CELL}white-space:nowrap;">${formatTime(e.firstAt)}<br>${formatTime(e.lastAt)}</td>`
            + `<td style="${CELL}direction:ltr;text-align:left;font-size:12px;">${paths}</td>`
            + `</tr>`;
    }).join('');

    const notificationRows = data.notifications.map((item, index) =>
        `<tr><td style="${NUM}">${index + 1}</td><td style="${CELL}white-space:pre-wrap;direction:ltr;text-align:left;font-size:12px;">${escapeHtml(item)}</td></tr>`).join('');

    return `<!doctype html><html lang="he" dir="rtl"><body style="margin:0;background:#f5f6f8;">
<div dir="rtl" style="max-width:760px;margin:0 auto;padding:20px 16px;font-family:Arial,Helvetica,sans-serif;font-size:14px;color:#1b2230;">
<h1 style="font-size:20px;margin:0 0 4px;">סיכום יומי: כל שירות ${escapeHtml(data.environment)}</h1>
<div style="color:#5d6676;margin-bottom:16px;">${formatTime(data.windowStart)} עד ${formatTime(data.windowEnd)} (שעון ישראל)</div>

${cardsHtml(data.cards)}

<h2 style="${H2}">שגיאות</h2>
<table cellspacing="8" cellpadding="0" style="width:100%;border-collapse:separate;margin:0 -8px 12px;"><tr>
${statTile(String(errorTotal), 'שגיאות', errorTotal ? '#b3261e' : '#1d7a4f')}
${statTile(String(data.errors.length), 'סוגי שגיאות')}
${statTile(String(ssr.total), 'עמודים שהוכנו לבוטים')}
${statTile(ssrFailRate, `נכשלו (${ssr.failures})`, ssr.failures ? '#b3261e' : '#1d7a4f')}
</tr></table>

${data.errors.length ? `<h2 style="font-size:16px;margin:18px 0 8px;">שגיאות לפי סוג</h2>
<table cellspacing="0" cellpadding="0" style="border-collapse:collapse;width:100%;background:#ffffff;border:1px solid #e3e6ec;">
<tr><th style="${HEAD}">שגיאה</th><th style="${HEAD}">כמה</th><th style="${HEAD}">אחוז</th><th style="${HEAD}">ראשונה / אחרונה</th><th style="${HEAD}">נתיבים נפוצים</th></tr>
${errorRows}
</table>

<h2 style="font-size:16px;margin:18px 0 8px;">שגיאות לפי שעה</h2>
${hourRow(data.errorsByHour)}` : ''}

<h2 style="font-size:16px;margin:18px 0 8px;">עמודים לבוטים (SSR)</h2>
<table cellspacing="0" cellpadding="0" style="border-collapse:collapse;width:100%;background:#ffffff;border:1px solid #e3e6ec;">
<tr><th style="${HEAD}">הוכנו</th><th style="${HEAD}">נכשלו</th><th style="${HEAD}">זמן חציוני</th><th style="${HEAD}">90% נטענו תוך</th><th style="${HEAD}">האיטי ביותר</th></tr>
<tr><td style="${NUM}">${ssr.total}</td><td style="${NUM}">${ssr.failures}</td><td style="${NUM}">${seconds(ssr.median)}</td><td style="${NUM}">${seconds(ssr.p90)}</td><td style="${NUM}">${seconds(ssr.slowest)}</td></tr>
</table>

${notificationRows ? `<h2 style="font-size:16px;margin:18px 0 8px;">התראות</h2>
<table cellspacing="0" cellpadding="0" style="border-collapse:collapse;width:100%;background:#ffffff;border:1px solid #e3e6ec;">${notificationRows}</table>` : ''}

<p style="color:#5d6676;font-size:12px;margin-top:20px;">המייל נשלח פעם ביום, גם כשאין שגיאות. אם הוא לא הגיע, שליחת המיילים מהשרת לא עובדת. ספירת השגיאות נשמרת בזיכרון השרת ומתאפסת כשהוא מאותחל; ספירת הכרטיסים נשמרת ב-Elasticsearch.</p>
</div></body></html>`;
};
