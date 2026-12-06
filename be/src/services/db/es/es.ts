import {Client} from '@elastic/elasticsearch';
import vars from "../../../vars";
import logger from "../../logger/logger";

let client: Client | null = null;
const MAX_LOGGED_QUERY_LENGTH = 300;

const getESClient = () => {
    if (!client) {
        logger.warning({service: "DB", message: "Making new elasticsearch client out of init process"});
        client = new Client(vars.serverSetups.elastic.connection);
    }
    return client;
}

const ESInit = async () => {
    if (!client) client = new Client(vars.serverSetups.elastic.connection);
    try {
        const health = await client.cluster.health();
        logger.log({service: "DB", message: 'Elasticsearch cluster health', payload: health});
    } catch (error) {
        logger.error({service: "DB", message: 'Error connecting to Elasticsearch:', payload: error});
        setTimeout(()=>ESInit(),vars.serverSetups.elastic.reconnectTimeout);
    }
};

const executeESQuery = async (query: object) => {
    const esClient = getESClient();
    const startedAt = Date.now();
    try {
        return await esClient.search(query);
    } catch (error) {
        // Index, query and wait time show which searches fail and whether they waited the full timeout
        const {index, ...body} = query as { index?: unknown };
        const err = error as Error;
        logger.error({service: "DB", message: 'Error executing Elasticsearch query:', payload: {
            name: err?.name,
            message: err?.message,
            stack: err?.stack,
            index,
            durationMs: Date.now() - startedAt,
            query: JSON.stringify(body).slice(0, MAX_LOGGED_QUERY_LENGTH),
        }});
        throw error;
    }
}

const executeESScrollQuery = async (scrollParams: { scroll_id: string; scroll: string }) => {
    const esClient = getESClient();
    try {
        return await esClient.scroll(scrollParams);
    } catch (error) {
        logger.error({service: "DB", message: 'Error executing Elasticsearch scroll query:', payload: error});
        throw error;
    }
}

const clearESScroll = async (scrollId: string) => {
    const esClient = getESClient();
    try {
        await esClient.clearScroll({ scroll_id: scrollId });
    } catch (error) {
        logger.error({service: "DB", message: 'Error clearing Elasticsearch scroll:', payload: error});
    }
}

export {ESInit, getESClient, executeESQuery, executeESScrollQuery, clearESScroll};
