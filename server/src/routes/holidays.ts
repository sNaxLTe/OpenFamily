import { Router } from 'express';
import { query, withTransaction } from '../db';
import { authMiddleware, AuthRequest, requireParent } from '../middleware/auth';
import { broadcast } from '../lib/broadcaster';
import { getPublicHolidays } from '../lib/publicHolidays';
import {
    buildSchoolHolidayImportUrl,
    parseSchoolHolidayRecords,
    parseSchoolYear,
    SCHOOL_HOLIDAYS_PAGE_SIZE,
    type SchoolHolidayRange,
} from '../lib/schoolHolidayImport';
import { readCappedBuffer, safeFetch } from '../lib/safeFetch';
import { dayInZone, familyTimeZone } from '../lib/timeZone';

const router = Router();
router.use(authMiddleware);

type SchoolZone = 'A' | 'B' | 'C';
const ZONES = new Set<SchoolZone>(['A', 'B', 'C']);
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const IMPORT_MAX_BYTES = 1_000_000;
const IMPORT_TIMEOUT_MS = 10_000;

const isRealDate = (value: unknown): value is string => {
    if (typeof value !== 'string' || !ISO_DATE.test(value)) return false;
    const parsed = new Date(`${value}T00:00:00Z`);
    return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
};

const parseZone = (value: unknown): SchoolZone | null => {
    if (typeof value !== 'string') return null;
    const zone = value.trim().toUpperCase().replace(/^ZONE\s+/, '') as SchoolZone;
    return ZONES.has(zone) ? zone : null;
};

const currentZone = async (userId: string): Promise<SchoolZone> => {
    const result = await query('SELECT school_zone FROM users WHERE id = $1', [userId]);
    return parseZone(result.rows[0]?.school_zone) ?? 'B';
};

const holidaySelect = `
    SELECT id,
           to_char(start_date, 'YYYY-MM-DD') AS start_date,
           to_char(end_date, 'YYYY-MM-DD') AS end_date,
           label, zone, created_at
    FROM school_holidays
`;

const getSchoolHoliday = async (id: string, userId: string) => {
    const result = await query(
        `${holidaySelect} WHERE id = $1 AND user_id = $2`,
        [id, userId],
    );
    return result.rows[0] ?? null;
};

interface RangeInput extends SchoolHolidayRange {
    label: string;
    zone: SchoolZone;
}

const parseRange = (body: any, fallbackZone: SchoolZone): RangeInput | null => {
    const label = typeof body?.label === 'string' ? body.label.trim() : '';
    const startDate = body?.start_date;
    const endDate = body?.end_date;
    const zone = body?.zone === undefined ? fallbackZone : parseZone(body.zone);
    if (!label || label.length > 255 || !isRealDate(startDate) || !isRealDate(endDate)) return null;
    if (!zone || endDate < startDate) return null;
    return { label, start_date: startDate, end_date: endDate, zone };
};

const notifyPlanning = (userId: string) => {
    // Holiday ranges belong to the same planning context as schedule_entries.
    // Existing planning subscribers therefore refresh without a new WS entity.
    broadcast(userId, { type: 'update', entity: 'planning', action: 'updated' });
};

// Year read: public holidays are deterministic; school ranges are family- and
// zone-scoped. Every signed-in family account may read them.
router.get('/', async (req: AuthRequest, res) => {
    try {
        const rawYear = req.query.year;
        const year = rawYear === undefined
            ? Number(dayInZone(new Date(), await familyTimeZone(req.userId!)).slice(0, 4))
            : Number(rawYear);
        if (!Number.isInteger(year) || year < 1583 || year > 4099) {
            return res.status(400).json({ success: false, error: 'year must be an integer between 1583 and 4099' });
        }
        const zone = await currentZone(req.userId!);
        const ranges = await query(
            `${holidaySelect}
             WHERE user_id = $1 AND zone = $2
               AND start_date <= $3::date AND end_date >= $4::date
             ORDER BY start_date, label, end_date`,
            [req.userId, zone, `${year}-12-31`, `${year}-01-01`],
        );
        return res.json({
            success: true,
            data: {
                publicHolidays: getPublicHolidays(year),
                schoolHolidays: ranges.rows,
                zone,
            },
        });
    } catch (error) {
        console.error('Get holidays error:', error);
        return res.status(500).json({ success: false, error: 'Internal server error' });
    }
});

router.put('/zone', requireParent, async (req: AuthRequest, res) => {
    try {
        const zone = parseZone(req.body?.zone);
        if (!zone) return res.status(400).json({ success: false, error: 'zone must be A, B or C' });
        await query('UPDATE users SET school_zone = $1 WHERE id = $2', [zone, req.userId]);
        notifyPlanning(req.userId!);
        return res.json({ success: true, data: { zone } });
    } catch (error) {
        console.error('Update school zone error:', error);
        return res.status(500).json({ success: false, error: 'Internal server error' });
    }
});

router.get('/school', async (req: AuthRequest, res) => {
    try {
        const ranges = await query(
            `${holidaySelect} WHERE user_id = $1 ORDER BY start_date, label, end_date`,
            [req.userId],
        );
        return res.json({ success: true, data: ranges.rows });
    } catch (error) {
        console.error('List school holidays error:', error);
        return res.status(500).json({ success: false, error: 'Internal server error' });
    }
});

router.post('/school', requireParent, async (req: AuthRequest, res) => {
    try {
        const zone = await currentZone(req.userId!);
        const range = parseRange(req.body, zone);
        if (!range) {
            return res.status(400).json({ success: false, error: 'label, valid start_date/end_date and zone A/B/C are required' });
        }
        const inserted = await query(
            `INSERT INTO school_holidays (user_id, start_date, end_date, label, zone)
             VALUES ($1, $2, $3, $4, $5)
             ON CONFLICT DO NOTHING
             RETURNING id`,
            [req.userId, range.start_date, range.end_date, range.label, range.zone],
        );
        const id = inserted.rows[0]?.id ?? (
            await query(
                `SELECT id FROM school_holidays
                 WHERE user_id = $1 AND start_date = $2 AND end_date = $3 AND label = $4 AND zone = $5`,
                [req.userId, range.start_date, range.end_date, range.label, range.zone],
            )
        ).rows[0]?.id;
        notifyPlanning(req.userId!);
        return res.json({ success: true, data: await getSchoolHoliday(id, req.userId!) });
    } catch (error) {
        console.error('Create school holiday error:', error);
        return res.status(500).json({ success: false, error: 'Internal server error' });
    }
});

router.put('/school/:id', requireParent, async (req: AuthRequest, res) => {
    try {
        if (!UUID.test(req.params.id)) {
            return res.status(404).json({ success: false, error: 'School holiday not found' });
        }
        const existing = await getSchoolHoliday(req.params.id, req.userId!);
        if (!existing) return res.status(404).json({ success: false, error: 'School holiday not found' });
        const range = parseRange({
            label: req.body?.label ?? existing.label,
            start_date: req.body?.start_date ?? existing.start_date,
            end_date: req.body?.end_date ?? existing.end_date,
            zone: req.body?.zone ?? existing.zone,
        }, existing.zone);
        if (!range) return res.status(400).json({ success: false, error: 'Invalid school holiday range' });
        await query(
            `UPDATE school_holidays
             SET start_date = $1, end_date = $2, label = $3, zone = $4
             WHERE id = $5 AND user_id = $6`,
            [range.start_date, range.end_date, range.label, range.zone, req.params.id, req.userId],
        );
        notifyPlanning(req.userId!);
        return res.json({ success: true, data: await getSchoolHoliday(req.params.id, req.userId!) });
    } catch (error) {
        if ((error as { code?: string })?.code === '23505') {
            return res.status(409).json({ success: false, error: 'An identical school holiday range already exists' });
        }
        console.error('Update school holiday error:', error);
        return res.status(500).json({ success: false, error: 'Internal server error' });
    }
});

router.delete('/school/:id', requireParent, async (req: AuthRequest, res) => {
    try {
        if (!UUID.test(req.params.id)) {
            return res.status(404).json({ success: false, error: 'School holiday not found' });
        }
        const result = await query(
            'DELETE FROM school_holidays WHERE id = $1 AND user_id = $2 RETURNING id',
            [req.params.id, req.userId],
        );
        if (result.rows.length === 0) {
            return res.status(404).json({ success: false, error: 'School holiday not found' });
        }
        notifyPlanning(req.userId!);
        return res.json({ success: true, message: 'School holiday deleted' });
    } catch (error) {
        console.error('Delete school holiday error:', error);
        return res.status(500).json({ success: false, error: 'Internal server error' });
    }
});

export type SchoolHolidayFetcher = (url: string) => Promise<unknown>;

const defaultSchoolHolidayFetcher: SchoolHolidayFetcher = async (url) => {
    const response = await safeFetch(url, {
        blockPrivate: true,
        timeoutMs: IMPORT_TIMEOUT_MS,
    });
    if (!response.ok) {
        await response.body?.cancel().catch(() => undefined);
        throw new Error(`Upstream HTTP ${response.status}`);
    }
    const body = await readCappedBuffer(response, IMPORT_MAX_BYTES);
    return JSON.parse(body.toString('utf8'));
};

let schoolHolidayFetcher = defaultSchoolHolidayFetcher;
export const setSchoolHolidayFetcherForTests = (fetcher?: SchoolHolidayFetcher): void => {
    schoolHolidayFetcher = fetcher ?? defaultSchoolHolidayFetcher;
};

const IMPORT_MAX_PAGES = 20;

/** Fetch every ODS page before any write; an incomplete/contradictory payload fails closed. */
const fetchSchoolHolidayPayload = async (zone: SchoolZone, schoolYear: string): Promise<unknown> => {
    const results: unknown[] = [];
    let firstPayload: Record<string, unknown> | null = null;
    let expectedTotal: number | null = null;
    let complete = false;

    for (let page = 0; page < IMPORT_MAX_PAGES; page += 1) {
        const payload = await schoolHolidayFetcher(
            buildSchoolHolidayImportUrl(zone, schoolYear, results.length),
        );
        if (!payload || typeof payload !== 'object' || Array.isArray(payload)
            || !Array.isArray((payload as Record<string, unknown>).results)) {
            throw new Error('Invalid school holiday upstream response');
        }
        const record = payload as Record<string, unknown>;
        if (firstPayload === null) firstPayload = record;

        if (record.total_count !== undefined) {
            const total = record.total_count;
            if (typeof total !== 'number' || !Number.isInteger(total) || total < 0) {
                throw new Error('Invalid school holiday total_count');
            }
            if (expectedTotal !== null && expectedTotal !== total) {
                throw new Error('School holiday total_count changed during pagination');
            }
            expectedTotal = total;
        }

        const pageRows = record.results as unknown[];
        results.push(...pageRows);
        if (expectedTotal !== null && results.length > expectedTotal) {
            throw new Error('School holiday pagination exceeded total_count');
        }
        if (expectedTotal !== null && results.length === expectedTotal) {
            complete = true;
            break;
        }
        if (pageRows.length < SCHOOL_HOLIDAYS_PAGE_SIZE) {
            if (expectedTotal !== null && results.length !== expectedTotal) {
                throw new Error('Incomplete school holiday upstream response');
            }
            complete = true;
            break;
        }
    }
    if (!complete) throw new Error('School holiday pagination did not terminate');

    return { ...(firstPayload ?? {}), results, total_count: expectedTotal ?? results.length };
};

router.post('/import', requireParent, async (req: AuthRequest, res) => {
    const schoolYear = parseSchoolYear(req.body?.schoolYear ?? req.body?.year);
    if (!schoolYear) {
        return res.status(400).json({ success: false, error: 'schoolYear must look like 2026-2027' });
    }

    try {
        const zone = req.body?.zone === undefined
            ? await currentZone(req.userId!)
            : parseZone(req.body.zone);
        if (!zone) return res.status(400).json({ success: false, error: 'zone must be A, B or C' });

        let payload: unknown;
        try {
            payload = await fetchSchoolHolidayPayload(zone, schoolYear);
        } catch (error) {
            console.warn('School holiday upstream fetch failed:', error instanceof Error ? error.message : String(error));
            return res.status(502).json({ success: false, error: 'School holiday service unavailable' });
        }
        const ranges = parseSchoolHolidayRecords(payload, zone, schoolYear);
        if (ranges.length === 0) {
            return res.status(502).json({ success: false, error: 'No usable school holiday range upstream' });
        }

        // No pooled connection is held during the upstream fetch. The broadcast
        // runs after COMMIT and cannot turn a committed import into a false 500.
        const created = await withTransaction(async (tx) => {
            let count = 0;
            await tx.query('UPDATE users SET school_zone = $1 WHERE id = $2', [zone, req.userId]);
            for (const range of ranges) {
                const inserted = await tx.query(
                    `INSERT INTO school_holidays (user_id, start_date, end_date, label, zone)
                     VALUES ($1, $2, $3, $4, $5)
                     ON CONFLICT DO NOTHING`,
                    [req.userId, range.start_date, range.end_date, range.label, range.zone],
                );
                count += inserted.rowCount ?? 0;
            }
            tx.afterCommit(() => notifyPlanning(req.userId!));
            return count;
        });
        return res.json({
            success: true,
            data: { imported: ranges.length, created, schoolYear, zone },
        });
    } catch (error) {
        console.error('Import school holidays error:', error);
        return res.status(500).json({ success: false, error: 'Internal server error' });
    }
});

export default router;
