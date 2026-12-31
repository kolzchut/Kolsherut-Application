import path from "path";

const indices :any = {
    production: {
        card: "srm__cards_20260226141535946891_275ed989",
        autocomplete: "srm__autocomplete_20260226141847128564_27ce41ff",
    },
    stage: {
        card: "srm__cards_20260226150255392734_05764288",
        autocomplete: "srm__autocomplete_20260226150608367558_4f737de8",
    },
    development:{
        card:"srm__cards_20260129133731521567_4f7801a8",
        autocomplete:"srm__autocomplete_20260129134047850681_2e67cc4e",
    }
}

// Node runs a timer with a NaN, zero, negative or over-24.8-day delay every 1 ms,
// which would mail the digest on every error; fall back to a day instead
const MAX_DIGEST_HOURS = 168;
const digestHours = (value?: string) => {
    const hours = parseFloat(value || '24');
    return Number.isFinite(hours) && hours > 0 && hours <= MAX_DIGEST_HOURS ? hours : 24;
}

export default {
    serverSetups: {
        origin: process.env.ORIGIN && process.env.ORIGIN.includes(',') ? process.env.ORIGIN.split(',').map(o => o.trim()) : (process.env.ORIGIN || '*'),
        canonicalOrigin: process.env.ORIGIN ? process.env.ORIGIN.split(',')[0].trim() : 'https://www.kolsherut.org.il',
        environment: process.env.ENV || 'local',
        port: process.env.PORT || 5000,
        elastic: {
            connection: {
                compression: true,
                node: process.env.ELASTIC_URL || 'http://localhost:9200',
                auth: {
                    username: process.env.ELASTIC_USERNAME || 'elastic',
                    password: process.env.ELASTIC_PASS || 'your-password'
                },
            },
            reconnectTimeout: parseInt(process.env.ELASTIC_RECONNECT_TIMEOUT || '5') * 1000,
            indices: indices[process.env.ENV as keyof typeof indices] || indices.dev,
            autocompleteMinScore: parseFloat(process.env.AUTOCOMPLETE_MIN_SCORE || '5000'),
            // Daily card counts and the last card list, for the cards section of the digest email
            cardsSummaryIndex: process.env.CARDS_SUMMARY_INDEX || 'srm__cards_daily_summary'
        }
    },
    defaultParams: {
        searchCards: {
            fast: {
                size: parseInt(process.env.SEARCHCARDS_FIRST_LENGTH || '50'),
                offset: 0,
                innerHitsSize: 5000
            },
            rest: {
                size: 300,
                offset: parseInt(process.env.SEARCHCARDS_FIRST_LENGTH || '50'),
                innerHitsSize: 5000
            }
        }
    },
    logs: {
        verbose: process.env.VERBOSE === 'true',
        logToFile: process.env.LOG_TO_FILE === 'true',
        loggerFolderPath: path.join(process.cwd(), 'logs'),
        logDuration: 60 * 1000 * parseInt(process.env.LOG_DURATION || '10'),
    },
    yaml_url: "https://raw.githubusercontent.com/kolzchut/openeligibility/refs/heads/main/taxonomy.tx.yaml",
    email: {
        SMTP_SERVER: process.env.SMTP_SERVER || 'smtp.gmail.com',
        SMTP_PORT: 587,
        EMAIL_NOTIFIER_SENDER_EMAIL:  process.env.EMAIL_NOTIFIER_SENDER_EMAIL,
        // SMTP login; falls back to the sender address, which is the login on servers like Gmail
        EMAIL_NOTIFIER_USERNAME: process.env.EMAIL_NOTIFIER_USERNAME || process.env.EMAIL_NOTIFIER_SENDER_EMAIL,
        EMAIL_NOTIFIER_PASSWORD: process.env.EMAIL_NOTIFIER_PASSWORD,
        EMAIL_NOTIFIER_RECIPIENT_LIST: (process.env.EMAIL_NOTIFIER_RECIPIENT_LIST || "ariel_ohana@webiks.com,eli.rabby@kolzchut.org.il,efrat.shamir@kolzchut.org.il").split(','),
        EMAIL_DIGEST_HOURS: digestHours(process.env.EMAIL_DIGEST_HOURS),
        EMAIL_BURST_THRESHOLD: parseInt(process.env.EMAIL_BURST_THRESHOLD || '15'),
        EMAIL_BURST_MINUTES: parseFloat(process.env.EMAIL_BURST_MINUTES || '15'),
    },
    sitemap:{
        minimumLastModifiedForCards: process.env.SITEMAP_MINIMUM_LAST_MODIFIED_FOR_CARDS || '2026-02-01T09:00:00',
    },
    ssr: {
        userAgent: 'KolSherutBot/1.0',
        routesToBlock: [
            "search",
            "card"
        ],
        puppeteerLaunchOptions: {
            headless: true,
            args: [
                '--no-sandbox',
                '--disable-setuid-sandbox',
                '--disable-dev-shm-usage',
                '--disable-gpu',
            ],
        },
        pageGotoOptions: {
            waitUntil: 'networkidle0',
            timeout: 30000,
        }
    }
};
