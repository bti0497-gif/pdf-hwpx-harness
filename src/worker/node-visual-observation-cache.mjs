import {createHash} from 'node:crypto';

const digest = value => createHash('sha256').update(value).digest('hex');
const validDigest = value => typeof value === 'string' && /^[a-f0-9]{64}$/u.test(value);

export function visualObservationRun(disk) {
    const canvasDigests = new WeakMap(), pages = new Map();
    let reused = 0, fresh = 0, witnessed = 0;

    function canvasDigest(canvas) {
        if (!canvasDigests.has(canvas)) {
            const hash = createHash('sha256').update(`${canvas.width}:${canvas.height}:`);
            canvasDigests.set(canvas, hash.update(canvas.data()).digest('hex'));
        }
        return canvasDigests.get(canvas);
    }

    function pageRecords(key) {
        if (!pages.has(key)) {
            let entries;
            try { entries = new Map(JSON.parse(disk.get(key))); }
            catch { /* Missing or invalid evidence is recomputed. */ }
            pages.set(key, {entries: entries ?? new Map(), dirty: false});
        }
        return pages.get(key);
    }

    function find(page, key) {
        return {get: () => page.entries.get(key), save(next) {
            page.entries.set(key, next);
            page.dirty = true;
        }};
    }

    return {
        canvasDigest,
        observation(source, output, binding) {
            // Group by exact page pixels, then bind the crop and current decision inputs.
            // The caller still rebuilds locations and page correspondence from the draft.
            const page = pageRecords(digest(JSON.stringify([source, output])));
            const key = digest(JSON.stringify(binding));
            const entry = find(page, key), record = entry.get();
            const valid = record?.result && typeof record.result.kind === 'string' && record.result.metrics &&
                (!record.crops || Array.isArray(record.crops) && record.crops.length === 2 && record.crops.every(validDigest));
            if (valid) reused++;
            else fresh++;
            return {cached: valid ? record : undefined, save: entry.save};
        },
        witness(source, crop) {
            // Independent recognition depends on the original crop alone.
            const entry = find(pageRecords(digest(JSON.stringify(['source-witness',source]))), digest(JSON.stringify(crop)));
            const record = entry.get();
            const valid = typeof record?.text === 'string' && Number.isFinite(record.confidence);
            if(valid)witnessed++;
            return {cached: valid ? record : undefined, save: entry.save};
        },
        commit() {
            for (const [key, page] of pages)
                if (page.dirty) disk.set(key, Buffer.from(JSON.stringify([...page.entries])));
        },
        stats() { return {reused, fresh, witnessed}; }
    };
}
