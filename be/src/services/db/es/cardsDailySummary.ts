import vars from "../../../vars";
import {getESClient, executeESQuery, executeESScrollQuery, clearESScroll} from "./es";

export type SummaryCard = {
    id: string,
    category: string,
    name: string
};

export type CategoryCount = {
    category: string,
    count: number
};

export type DaySummary = {
    date: string,
    taken_at: number,
    total: number,
    added: number | null,
    removed: number | null,
    by_category: Array<CategoryCount>
};

// The card list of the last run is kept in one document, so the next run can tell what was added and removed
const LATEST_CARDS_ID = 'latest_cards';
const PAGE_SIZE = 9000;
const SCROLL_TIME = '30s';
const NO_CATEGORY = '';

const INDEX_MAPPINGS = {
    properties: {
        date: {type: 'date', format: 'yyyy-MM-dd'},
        taken_at: {type: 'date', format: 'epoch_millis'},
        total: {type: 'integer'},
        added: {type: 'integer'},
        removed: {type: 'integer'},
        // Stored but not indexed, so the number of categories or cards never adds mapped fields
        by_category: {type: 'object', enabled: false},
        cards: {type: 'object', enabled: false},
    }
};

const summaryIndex = () => vars.serverSetups.elastic.cardsSummaryIndex;

const toSummaryCard = (hit: any): SummaryCard => ({
    id: hit._source.card_id,
    category: hit._source.response_category || NO_CATEGORY,
    // The city tells apart branches of the same service, which share a name
    name: [hit._source.service_name, hit._source.organization_name, hit._source.branch_city].filter(Boolean).join(' - '),
});

/** Reads every card in the cards index with only the fields the daily summary needs. */
export const fetchCurrentCards = async (): Promise<Array<SummaryCard>> => {
    const cards: Array<SummaryCard> = [];
    let result: any = await executeESQuery({
        index: vars.serverSetups.elastic.indices.card,
        scroll: SCROLL_TIME,
        size: PAGE_SIZE,
        body: {
            query: {match_all: {}},
            _source: ['card_id', 'response_category', 'service_name', 'organization_name', 'branch_city'],
        },
    });
    let scrollId = result._scroll_id;
    let hits = result.hits?.hits || [];
    while (hits.length) {
        cards.push(...hits.map(toSummaryCard));
        if (!scrollId) break;
        result = await executeESScrollQuery({scroll_id: scrollId, scroll: SCROLL_TIME});
        scrollId = result._scroll_id;
        hits = result.hits?.hits || [];
    }
    if (scrollId) await clearESScroll(scrollId);
    return cards;
};

/** Creates the summary index on first use. */
export const ensureSummaryIndex = async () => {
    const client = getESClient();
    if (await client.indices.exists({index: summaryIndex()})) return;
    await client.indices.create({index: summaryIndex(), mappings: INDEX_MAPPINGS as any});
};

/** Returns the card list saved by the previous run, or null on the first run. */
export const fetchPreviousCards = async (): Promise<{taken_at: number, cards: Array<SummaryCard>} | null> => {
    const client = getESClient();
    const response = await client.get({index: summaryIndex(), id: LATEST_CARDS_ID}, {ignore: [404]});
    if (!response.found) return null;
    return response._source as {taken_at: number, cards: Array<SummaryCard>};
};

/** Returns the saved daily summaries, newest first. */
export const fetchRecentDays = async (days: number): Promise<Array<DaySummary>> => {
    const result: any = await executeESQuery({
        index: summaryIndex(),
        size: days,
        body: {
            query: {exists: {field: 'date'}},
            sort: [{date: 'desc'}],
        },
    });
    return (result.hits?.hits || []).map((hit: any) => hit._source as DaySummary);
};

/** Saves today's summary (one document per Israel date) and the card list for the next run. */
export const saveDay = async (day: DaySummary, cards: Array<SummaryCard>) => {
    const client = getESClient();
    await client.index({index: summaryIndex(), id: day.date, document: day});
    await client.index({index: summaryIndex(), id: LATEST_CARDS_ID, document: {taken_at: day.taken_at, cards}, refresh: true});
};
