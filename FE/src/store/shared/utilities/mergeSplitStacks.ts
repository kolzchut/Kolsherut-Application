import {IBranch, IOrganization, IService} from "../../../types/serviceType.ts";

const normalize = (text?: string) => (text || '').replace(/\s+/g, ' ').trim();

const getStackKey = (service: IService): string =>
    JSON.stringify([normalize(service.service_name), normalize(service.service_description)]);

const mergeOrganizations = (existing: IOrganization[], added: IOrganization[]): IOrganization[] => {
    const merged = existing.map(organization => ({...organization, branches: [...organization.branches]}));
    added.forEach(organization => {
        const target = merged.find(current => current.id === organization.id);
        if (!target) return merged.push({...organization, branches: [...organization.branches]});
        const knownBranchIds = new Set(target.branches.map((branch: IBranch) => branch.id));
        target.branches.push(...organization.branches.filter(branch => !knownBranchIds.has(branch.id)));
    });
    return merged.sort((a, b) => b.branches.length - a.branches.length);
};

/**
 * Search results arrive in two batches and the server stacks each batch on its own, so a stack
 * whose services fall in both batches comes back twice. Joins such stacks (same name and
 * description) into the first one, keeping its place in the list.
 */
export const mergeSplitStacks = (services: IService[]): IService[] => {
    const stacks = new Map<string, IService>();
    services.forEach(service => {
        const stackKey = getStackKey(service);
        const existing = stacks.get(stackKey);
        if (!existing) return stacks.set(stackKey, service);
        stacks.set(stackKey, {
            ...existing,
            organizations: mergeOrganizations(existing.organizations, service.organizations)
        });
    });
    return Array.from(stacks.values());
};
