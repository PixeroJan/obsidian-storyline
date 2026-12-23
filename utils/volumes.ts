export interface VolumeDefinition {
    [key: string]: unknown;
    id: string;
    title: string;
    acts: number[];
    wordGoal?: unknown;
    charGoal?: unknown;
    deadline?: unknown;
}

export interface NormalizedVolumes {
    volumes: VolumeDefinition[];
    volumeIdSeq: number;
}

export const MAX_VOLUME_ACT = 9999;
export const MAX_VOLUME_RANGE = 1000;

function isRecord(value: unknown): value is Record<string, unknown> {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function volumeIdNumber(id: string): number {
    const match = /^v(\d+)$/i.exec(id);
    return match ? Number(match[1]) : 0;
}

export function parseVolumeActs(raw: unknown): number[] {
    const acts: number[] = [];
    const addAct = (value: number) => {
        if (Number.isSafeInteger(value) && value > 0 && value <= MAX_VOLUME_ACT && value !== 99) {
            acts.push(value);
        }
    };
    const addToken = (token: unknown) => {
        if (typeof token !== 'string' && typeof token !== 'number') return;
        const text = String(token).trim();
        if (!text) return;
        const range = /^(\d+)\s*[-\u2013\u2014]\s*(\d+)$/.exec(text);
        if (range) {
            const first = Number(range[1]);
            const last = Number(range[2]);
            const low = Math.min(first, last);
            const high = Math.max(first, last);
            if (!Number.isSafeInteger(low) || !Number.isSafeInteger(high)
                || low < 0 || high > MAX_VOLUME_ACT || high - low + 1 > MAX_VOLUME_RANGE) return;
            for (let act = low; act <= high; act++) addAct(act);
            return;
        }
        if (/^\d+$/.test(text)) addAct(Number(text));
    };

    if (Array.isArray(raw)) {
        for (const item of raw) {
            if (typeof item === 'string') item.split(',').forEach(addToken);
            else addToken(item);
        }
    } else if (typeof raw === 'string') {
        raw.split(',').forEach(addToken);
    } else {
        addToken(raw);
    }

    return [...new Set(acts)].sort((a, b) => a - b);
}

export function parseVolumeActInput(raw: string): { acts: number[]; invalidTokens: string[] } {
    const acts: number[] = [];
    const invalidTokens: string[] = [];
    for (const tokenValue of raw.split(',')) {
        const token = tokenValue.trim();
        if (!token) continue;
        const range = /^(\d+)\s*[-\u2013\u2014]\s*(\d+)$/.exec(token);
        if (range) {
            const first = Number(range[1]);
            const last = Number(range[2]);
            const low = Math.min(first, last);
            const high = Math.max(first, last);
            if (!Number.isSafeInteger(low) || !Number.isSafeInteger(high)
                || low < 1 || high > MAX_VOLUME_ACT || high - low + 1 > MAX_VOLUME_RANGE
                || (low <= 99 && high >= 99)) {
                invalidTokens.push(token);
                continue;
            }
            for (let act = low; act <= high; act++) acts.push(act);
            continue;
        }
        if (!/^\d+$/.test(token)) {
            invalidTokens.push(token);
            continue;
        }
        const act = Number(token);
        if (act < 1 || act > MAX_VOLUME_ACT || act === 99) invalidTokens.push(token);
        else acts.push(act);
    }
    return { acts: [...new Set(acts)].sort((a, b) => a - b), invalidTokens };
}

export function getVolumeActNumber(act: unknown): number | undefined {
    let number: number | undefined;
    if (typeof act === 'number' && Number.isSafeInteger(act)) number = act;
    else if (typeof act === 'string' && /^\d+$/.test(act.trim())) number = Number(act.trim());
    if (number === undefined || number <= 0 || number > MAX_VOLUME_ACT || number === 99) return undefined;
    return number;
}

export function normalizeVolumes(raw: unknown, storedSequence: unknown = 0): NormalizedVolumes {
    const entries = Array.isArray(raw) ? raw.filter(isRecord) : [];
    const sequence = Number(storedSequence);
    let volumeIdSeq = Number.isSafeInteger(sequence) && sequence > 0 ? sequence : 0;
    const explicitIds = entries.map(entry => typeof entry.id === 'string' ? entry.id.trim() : '');
    for (const id of explicitIds) volumeIdSeq = Math.max(volumeIdSeq, volumeIdNumber(id));

    const usedIds = new Set(explicitIds.filter(Boolean));
    const seenIds = new Set<string>();
    const volumes = entries.map((entry, index): VolumeDefinition => {
        const originalId = explicitIds[index];
        let id = originalId;
        if (!id || seenIds.has(id)) {
            do {
                volumeIdSeq++;
                id = `v${volumeIdSeq}`;
            } while (usedIds.has(id));
            usedIds.add(id);
        }
        seenIds.add(id);

        return {
            ...entry,
            id,
            title: typeof entry.title === 'string' ? entry.title : '',
            acts: parseVolumeActs(entry.acts),
        };
    });

    return { volumes, volumeIdSeq };
}

export function getVolumeForAct(
    volumes: VolumeDefinition[],
    act: unknown,
): VolumeDefinition | undefined {
    const number = getVolumeActNumber(act);
    if (number === undefined) return undefined;
    return volumes.find(volume => volume.acts.includes(number));
}

export function nextVolumeId(volumes: VolumeDefinition[], storedSequence = 0): string {
    let sequence = Math.max(storedSequence, ...volumes.map(volume => volumeIdNumber(volume.id)), 0);
    const ids = new Set(volumes.map(volume => volume.id));
    do {
        sequence++;
    } while (ids.has(`v${sequence}`));
    return `v${sequence}`;
}