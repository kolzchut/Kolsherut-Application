import logger from "../services/logger/logger";
import getTaxonomy from "./taxonomy/getTaxonomy";
import {
    CategoryCount, DaySummary, SummaryCard,
    ensureSummaryIndex, fetchCurrentCards, fetchPreviousCards, fetchRecentDays, saveDay
} from "../services/db/es/cardsDailySummary";

export type CategoryRow = {
    category: string,
    label: string,
    count: number,
    // null when there is no earlier day to compare with
    change: number | null
};

export type CardsSummary = {
    total: number,
    // When the card list we compare with was saved; null on the first run
    previousAt: number | null,
    added: Array<SummaryCard>,
    removed: Array<SummaryCard>,
    categories: Array<CategoryRow>,
    // Earlier days, newest first, today not included
    history: Array<DaySummary>
};

const TIME_ZONE = 'Asia/Jerusalem';
const HISTORY_DAYS = 14;
const RESPONSE_SLUG_PREFIX = 'human_services:';
const NO_CATEGORY_LABEL = 'ללא קטגוריה';

/** Returns the date (YYYY-MM-DD) in Israel time. */
export const israelDate = (ms: number) =>
    new Intl.DateTimeFormat('en-CA', {timeZone: TIME_ZONE, year: 'numeric', month: '2-digit', day: '2-digit'}).format(new Date(ms));

export const countByCategory = (cards: Array<SummaryCard>): Array<CategoryCount> => {
    const counts = new Map<string, number>();
    cards.forEach(({category}) => counts.set(category, (counts.get(category) || 0) + 1));
    return [...counts.entries()]
        .map(([category, count]) => ({category, count}))
        .sort((a, b) => b.count - a.count);
};

export const diffCards = (previous: Array<SummaryCard>, current: Array<SummaryCard>) => {
    const previousIds = new Set(previous.map(({id}) => id));
    const currentIds = new Set(current.map(({id}) => id));
    return {
        added: current.filter(({id}) => !previousIds.has(id)),
        removed: previous.filter(({id}) => !currentIds.has(id)),
    };
};

/**
 * Hebrew names of the top-level response categories ("health" -> "בריאות"), from the taxonomy file.
 * Returns an empty map when the taxonomy can't be read, so the email shows the English slugs instead.
 */
const fetchCategoryLabels = async (): Promise<Map<string, string>> => {
    try {
        const {responses} = await getTaxonomy();
        return new Map((responses.items || []).map((item: any) => [
            String(item.slug).replace(RESPONSE_SLUG_PREFIX, ''),
            item.name?.tx?.he ?? item.name?.source ?? item.slug,
        ]));
    } catch (e) {
        logger.error({service: "cardsSummary", message: "Failed to read category names from the taxonomy", payload: String(e)});
        return new Map();
    }
};

const categoryRows = (today: Array<CategoryCount>, previous: DaySummary | undefined, labels: Map<string, string>): Array<CategoryRow> => {
    const previousCounts = new Map((previous?.by_category || []).map(({category, count}) => [category, count]));
    const rows = today.map(({category, count}) => ({
        category,
        label: category ? labels.get(category) || category : NO_CATEGORY_LABEL,
        count,
        change: previous ? count - (previousCounts.get(category) || 0) : null,
    }));
    // A category that had cards yesterday and has none today still gets a row
    previousCounts.forEach((count, category) => {
        if (today.some(row => row.category === category)) return;
        rows.push({category, label: category ? labels.get(category) || category : NO_CATEGORY_LABEL, count: 0, change: -count});
    });
    return rows;
};

/**
 * Counts today's cards, compares them with the list saved by the previous run, saves today's
 * numbers and card list to the summary index, and returns what the digest email shows.
 */
export const collectCardsSummary = async (now = Date.now()): Promise<CardsSummary> => {
    await ensureSummaryIndex();
    const [cards, previous, recentDays, labels] = await Promise.all([
        fetchCurrentCards(), fetchPreviousCards(), fetchRecentDays(HISTORY_DAYS + 1), fetchCategoryLabels(),
    ]);
    const date = israelDate(now);
    // A second run on the same day overwrites that day, so compare with the days before it
    const history = recentDays.filter(day => day.date !== date).slice(0, HISTORY_DAYS);
    const {added, removed} = previous ? diffCards(previous.cards, cards) : {added: [], removed: []};
    const byCategory = countByCategory(cards);

    await saveDay({
        date,
        taken_at: now,
        total: cards.length,
        added: previous ? added.length : null,
        removed: previous ? removed.length : null,
        by_category: byCategory,
    }, cards);

    return {
        total: cards.length,
        previousAt: previous?.taken_at ?? null,
        added,
        removed,
        categories: categoryRows(byCategory, history[0], labels),
        history,
    };
};
