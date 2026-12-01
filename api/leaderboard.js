// GET /api/leaderboard?limit=50&page=0
// Returns top wallets ranked by total_score from the scores table.

// GET  /api/leaderboard?stats=1  -> { visitors, wallets } for the home page stats strip
// POST /api/leaderboard?stats=1  -> records this visitor once (salted IP hash), then returns the same
// (Folded into this function to stay inside the Vercel Hobby 12-function limit.)

const crypto = require('crypto');
const { getDb, ensureSchema } = require('../lib/db');

async function siteStats(req, res) {
  const db = getDb();
  await ensureSchema();
  await db`
    CREATE TABLE IF NOT EXISTS site_visitors (
      id         TEXT PRIMARY KEY,
      first_seen TIMESTAMPTZ DEFAULT NOW()
    )
  `;
  if (req.method === 'POST') {
    const ip = String(req.headers['x-forwarded-for'] || req.socket?.remoteAddress || '').split(',')[0].trim();
    if (ip) {
      const salt = process.env.VISITOR_SALT || 'foxxy-visitors';
      const id = crypto.createHash('sha256').update(salt + ':' + ip).digest('hex');
      await db`INSERT INTO site_visitors (id) VALUES (${id}) ON CONFLICT (id) DO NOTHING`;
    }
  }
  const [v, w] = await Promise.all([
    db`SELECT COUNT(*) AS cnt FROM site_visitors`,
    db`SELECT COUNT(*) AS cnt FROM scores`,
  ]);
  // VISITOR_BASE = the real all-time visitor total from Vercel Analytics on the day this counter went live.
  const base = parseInt(process.env.VISITOR_BASE || '0', 10) || 0;
  res.setHeader('Cache-Control', 'no-store');
  return res.status(200).json({
    visitors: base + parseInt(v[0]?.cnt || 0, 10),
    wallets:  parseInt(w[0]?.cnt || 0, 10),
  });
}

module.exports = async (req, res) => {
  if (req.query.stats) {
    if (req.method !== 'GET' && req.method !== 'POST') return res.status(405).end();
    try { return await siteStats(req, res); }
    catch (err) {
      console.error('stats error:', err);
      return res.status(500).json({ error: 'Failed to load stats.' });
    }
  }
  if (req.method !== 'GET') return res.status(405).end();

  const limit  = Math.min(parseInt(req.query.limit  || 50),  100);
  const page   = Math.max(parseInt(req.query.page   || 0),   0);
  const offset = page * limit;

  try {
    const db = getDb();
    await ensureSchema();

    const [rows, countRow] = await Promise.all([
      db`
        SELECT wallet, total_score, breakdown, scored_at
        FROM scores
        ORDER BY total_score DESC, scored_at ASC
        LIMIT ${limit} OFFSET ${offset}
      `,
      db`SELECT COUNT(*) AS cnt FROM scores`,
    ]);

    const total = parseInt(countRow[0]?.cnt || 0);

    const entries = rows.map((row, i) => ({
      rank:       offset + i + 1,
      wallet:     row.wallet,
      score:      row.total_score,
      projects:   row.breakdown?.projects   || [],
      nft_count:  row.breakdown?.nft_count  || 0,
      scored_at:  row.scored_at,
    }));

    return res.status(200).json({ entries, total, page, limit });
  } catch (err) {
    console.error('leaderboard error:', err);
    return res.status(500).json({ error: 'Failed to load leaderboard.' });
  }
};
