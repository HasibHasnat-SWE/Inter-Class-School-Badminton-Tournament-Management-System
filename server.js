require('dotenv').config();
const path = require('path');
const express = require('express');
const cookieParser = require('cookie-parser');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { query, withTransaction, initializeDatabase } = require('./database');

const app = express();
const PORT = Number(process.env.PORT) || 3000;
const JWT_SECRET = process.env.JWT_SECRET;

if (!JWT_SECRET) {
  throw new Error('JWT_SECRET must be defined in .env');
}

app.use(express.json());
app.use(cookieParser());
app.use(express.static(path.join(__dirname, 'public')));

// ============================================================================
// Utility Algorithms
// ============================================================================

function fisherYatesShuffle(items) {
  const arr = [...items];
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

const TEAM_ADJECTIVES = [
  'Crimson', 'Azure', 'Emerald', 'Golden', 'Thunder', 'Velocity', 'Apex',
  'Cobalt', 'Solar', 'Phantom', 'Titan', 'Vanguard', 'Blaze', 'Storm',
  'Nova', 'Iron', 'Falcon', 'Obsidian', 'Zenith', 'Radiant', 'Silver',
  'Shadow', 'Vortex', 'Emerald', 'Royal', 'Strike', 'Pulse', 'Horizon'
];

const TEAM_NOUNS = [
  'Smashers', 'Shuttlers', 'Raptors', 'Falcons', 'Strikers', 'Aces',
  'Netters', 'Racquets', 'Hawks', 'Titans', 'Chargers', 'Vipers',
  'Comets', 'Dragons', 'Spartans', 'Phoenix', 'Wolves', 'Dynamos',
  'Knights', 'Cyclones', 'Arrows', 'Sparks', 'Guardians', 'Lions'
];

function generateUniqueTeamName(className, usedNamesSet) {
  const cleanClass = className.trim();
  const maxCombinations = TEAM_ADJECTIVES.length * TEAM_NOUNS.length;

  for (let attempt = 0; attempt < maxCombinations * 2; attempt++) {
    const adj = TEAM_ADJECTIVES[Math.floor(Math.random() * TEAM_ADJECTIVES.length)];
    const noun = TEAM_NOUNS[Math.floor(Math.random() * TEAM_NOUNS.length)];
    const candidate = `${cleanClass} - ${adj} ${noun}`;
    if (!usedNamesSet.has(candidate.toLowerCase())) {
      usedNamesSet.add(candidate.toLowerCase());
      return candidate;
    }
  }

  let counter = 1;
  while (true) {
    const fallback = `${cleanClass} - Squad ${counter}`;
    if (!usedNamesSet.has(fallback.toLowerCase())) {
      usedNamesSet.add(fallback.toLowerCase());
      return fallback;
    }
    counter++;
  }
}

function determineStageType(matchCount) {
  if (matchCount === 2) return 'SEMIFINAL';
  if (matchCount === 1) return 'FINAL';
  return 'KNOCKOUT';
}

function formatStudentId(numericId) {
  const year = new Date().getFullYear();
  return `BDM-${year}-${String(numericId).padStart(4, '0')}`;
}

// ============================================================================
// Authentication Middleware
// ============================================================================

async function requireAdminAuth(req, res, next) {
  const token =
    req.cookies?.admin_token ||
    (req.headers.authorization?.startsWith('Bearer ')
      ? req.headers.authorization.slice(7)
      : null);

  if (!token) {
    return res.status(401).json({ error: 'Authentication required.' });
  }

  try {
    const payload = jwt.verify(token, JWT_SECRET);
    const { rows } = await query(
      'SELECT id, username FROM admins WHERE id = $1',
      [payload.id]
    );

    if (rows.length === 0) {
      return res.status(401).json({ error: 'Invalid admin session.' });
    }

    req.admin = rows[0];
    next();
  } catch (err) {
    return res.status(401).json({ error: 'Session expired or invalid.' });
  }
}

// ============================================================================
// Public REST API Routes
// ============================================================================

// Dynamic class list derived strictly from DB records
app.get('/api/classes', async (req, res) => {
  try {
    const { rows } = await query(`
      SELECT DISTINCT TRIM(class_name) AS class_name FROM students
      UNION
      SELECT DISTINCT TRIM(class_name) AS class_name FROM teams
      ORDER BY class_name ASC
    `);
    res.json({ classes: rows.map((r) => r.class_name) });
  } catch (err) {
    res.status(500).json({ error: 'Failed to load classes.' });
  }
});

// Live tournament overview metrics
app.get('/api/overview', async (req, res) => {
  try {
    const [studentsRes, teamsRes, totalMatchesRes, finishedMatchesRes, finalRes] =
      await Promise.all([
        query('SELECT COUNT(*)::int AS count FROM students'),
        query('SELECT COUNT(*)::int AS count FROM teams WHERE is_active = TRUE'),
        query('SELECT COUNT(*)::int AS count FROM matches'),
        query("SELECT COUNT(*)::int AS count FROM matches WHERE status = 'FINISHED'"),
        query(`
          SELECT m.winner_team_id, t.team_name, t.class_name
          FROM matches m
          JOIN teams t ON t.id = m.winner_team_id
          WHERE m.stage_type = 'FINAL' AND m.status = 'FINISHED'
          ORDER BY m.id DESC
          LIMIT 1
        `)
      ]);

    res.json({
      total_students: studentsRes.rows[0].count,
      active_teams: teamsRes.rows[0].count,
      total_matches: totalMatchesRes.rows[0].count,
      finished_matches: finishedMatchesRes.rows[0].count,
      champion: finalRes.rows[0] || null
    });
  } catch (err) {
    res.status(500).json({ error: 'Failed to load tournament overview.' });
  }
});

// 3.1 Dynamic Student Registration
app.post('/api/students/register', async (req, res) => {
  const name = String(req.body.name || '').trim();
  const className = String(req.body.class_name || '').trim();
  const roll = String(req.body.roll || '').trim();
  const mobile = String(req.body.mobile || '').trim();

  if (!name || !className || !roll || !mobile) {
    return res.status(400).json({
      error: 'All fields (Name, Class, Roll, and Mobile Number) are required.'
    });
  }

  try {
    const student = await withTransaction(async (client) => {
      const duplicate = await client.query(
        'SELECT id, generated_student_id FROM students WHERE LOWER(TRIM(class_name)) = LOWER($1) AND LOWER(TRIM(roll)) = LOWER($2)',
        [className, roll]
      );

      if (duplicate.rows.length > 0) {
        const err = new Error(
          `A student from "${className}" with Roll "${roll}" is already registered (ID: ${duplicate.rows[0].generated_student_id}).`
        );
        err.statusCode = 409;
        throw err;
      }

      const insertResult = await client.query(
        'INSERT INTO students (name, class_name, roll, mobile) VALUES ($1, $2, $3, $4) RETURNING id',
        [name, className, roll, mobile]
      );

      const newId = Number(insertResult.rows[0].id);
      const generatedStudentId = formatStudentId(newId);

      await client.query(
        'UPDATE students SET generated_student_id = $1 WHERE id = $2',
        [generatedStudentId, newId]
      );

      const fullStudent = await client.query(
        `
        SELECT s.id, s.generated_student_id, s.name, s.class_name, s.roll, s.mobile, s.team_id, s.created_at,
               t.team_name
        FROM students s
        LEFT JOIN teams t ON t.id = s.team_id
        WHERE s.id = $1
        `,
        [newId]
      );

      return fullStudent.rows[0];
    });

    return res.status(201).json({
      message: 'Registration successful.',
      student
    });
  } catch (err) {
    return res.status(err.statusCode || 500).json({
      error: err.message || 'Failed to register student.'
    });
  }
});

// Public student status check by Student ID, Name, or Roll
app.get('/api/students/lookup', async (req, res) => {
  const search = String(req.query.q || '').trim();
  if (!search) {
    return res.status(400).json({ error: 'Please enter a Student ID, Name, or Roll.' });
  }

  try {
    const likeParam = `%${search}%`;
    const { rows } = await query(
      `
      SELECT s.generated_student_id, s.name, s.class_name, s.roll, s.team_id,
             t.team_name, t.is_active AS team_active
      FROM students s
      LEFT JOIN teams t ON t.id = s.team_id
      WHERE LOWER(s.generated_student_id) LIKE LOWER($1)
         OR LOWER(s.name) LIKE LOWER($1)
         OR LOWER(s.roll) = LOWER($2)
      ORDER BY s.id DESC
      LIMIT 20
      `,
      [likeParam, search]
    );

    res.json({ students: rows });
  } catch (err) {
    res.status(500).json({ error: 'Failed to search students.' });
  }
});

// Public active teams roster
app.get('/api/teams', async (req, res) => {
  try {
    const { rows } = await query(`
      SELECT t.id, t.team_name, t.class_name, t.is_active,
             p1.name AS player1_name, p1.generated_student_id AS player1_code, p1.roll AS player1_roll,
             p2.name AS player2_name, p2.generated_student_id AS player2_code, p2.roll AS player2_roll
      FROM teams t
      LEFT JOIN students p1 ON p1.id = t.player1_id
      LEFT JOIN students p2 ON p2.id = t.player2_id
      WHERE t.is_active = TRUE
      ORDER BY t.class_name ASC, t.team_name ASC
    `);

    res.json({ teams: rows });
  } catch (err) {
    res.status(500).json({ error: 'Failed to load teams.' });
  }
});

// 3.5 Public Matches Feed
app.get('/api/matches', async (req, res) => {
  try {
    const { rows } = await query(`
      SELECT m.id, m.round_number, m.stage_type, m.team1_id, m.team2_id,
             m.team1_score, m.team2_score, m.winner_team_id, m.status,
             t1.team_name AS team1_name, t1.class_name AS team1_class,
             t2.team_name AS team2_name, t2.class_name AS team2_class,
             tw.team_name AS winner_team_name
      FROM matches m
      JOIN teams t1 ON t1.id = m.team1_id
      JOIN teams t2 ON t2.id = m.team2_id
      LEFT JOIN teams tw ON tw.id = m.winner_team_id
      ORDER BY m.round_number ASC, m.id ASC
    `);

    res.json({ matches: rows });
  } catch (err) {
    res.status(500).json({ error: 'Failed to load matches.' });
  }
});

// 3.6 Public Inquiry Submission
app.post('/api/inquiries', async (req, res) => {
  const studentReference = String(req.body.student_reference || '').trim();
  const mobile = String(req.body.mobile || '').trim();
  const description = String(req.body.description || '').trim();

  if (!studentReference || !mobile || !description) {
    return res.status(400).json({
      error: 'Student Reference (ID or Name/Roll), Mobile Number, and Issue Description are required.'
    });
  }

  try {
    const { rows } = await query(
      'INSERT INTO inquiries (student_reference, mobile, description) VALUES ($1, $2, $3) RETURNING *',
      [studentReference, mobile, description]
    );

    res.status(201).json({
      message: 'Inquiry submitted successfully.',
      inquiry: rows[0]
    });
  } catch (err) {
    res.status(500).json({ error: 'Failed to submit inquiry.' });
  }
});

// Public inquiry tracker
app.get('/api/inquiries/track', async (req, res) => {
  const ref = String(req.query.ref || '').trim();
  if (!ref) {
    return res.status(400).json({ error: 'Provide a Student Reference or Mobile Number.' });
  }

  try {
    const likeRef = `%${ref}%`;
    const { rows } = await query(
      `
      SELECT id, student_reference, description, status, admin_reply, created_at
      FROM inquiries
      WHERE LOWER(student_reference) LIKE LOWER($1)
         OR TRIM(mobile) = TRIM($2)
      ORDER BY created_at DESC
      `,
      [likeRef, ref]
    );

    res.json({ inquiries: rows });
  } catch (err) {
    res.status(500).json({ error: 'Failed to track inquiries.' });
  }
});

// ============================================================================
// Admin Authentication & Account Management Endpoints
// ============================================================================

app.post('/api/admin/login', async (req, res) => {
  const username = String(req.body.username || '').trim();
  const password = String(req.body.password || '');

  if (!username || !password) {
    return res.status(400).json({ error: 'Username and password are required.' });
  }

  try {
    const { rows } = await query(
      'SELECT id, username, password_hash FROM admins WHERE username = $1',
      [username]
    );
    const admin = rows[0];

    if (!admin || !bcrypt.compareSync(password, admin.password_hash)) {
      return res.status(401).json({ error: 'Invalid admin credentials.' });
    }

    const token = jwt.sign({ id: admin.id, username: admin.username }, JWT_SECRET, {
      expiresIn: '12h'
    });

    res.cookie('admin_token', token, {
      httpOnly: true,
      sameSite: 'strict',
      maxAge: 12 * 60 * 60 * 1000
    });

    res.json({
      message: 'Authenticated successfully.',
      admin: { id: admin.id, username: admin.username }
    });
  } catch (err) {
    res.status(500).json({ error: 'Authentication failed.' });
  }
});

app.post('/api/admin/logout', (req, res) => {
  res.clearCookie('admin_token');
  res.json({ message: 'Logged out.' });
});

app.get('/api/admin/me', requireAdminAuth, (req, res) => {
  res.json({ admin: req.admin });
});

// List all admin accounts
app.get('/api/admin/admins', requireAdminAuth, async (req, res) => {
  try {
    const { rows } = await query('SELECT id, username FROM admins ORDER BY id ASC');
    res.json({
      admins: rows,
      current_admin_id: req.admin.id
    });
  } catch (err) {
    res.status(500).json({ error: 'Failed to load admin accounts.' });
  }
});

// Create a new admin account
app.post('/api/admin/admins', requireAdminAuth, async (req, res) => {
  const username = String(req.body.username || '').trim();
  const password = String(req.body.password || '');

  if (!username || username.length < 3) {
    return res.status(400).json({
      error: 'Username must be at least 3 characters long.'
    });
  }

  if (/\s/.test(username)) {
    return res.status(400).json({
      error: 'Username cannot contain spaces.'
    });
  }

  if (!password || password.length < 6) {
    return res.status(400).json({
      error: 'Password must be at least 6 characters long.'
    });
  }

  try {
    const existing = await query(
      'SELECT id FROM admins WHERE LOWER(TRIM(username)) = LOWER($1)',
      [username]
    );

    if (existing.rows.length > 0) {
      return res.status(409).json({
        error: `Admin username "${username}" already exists.`
      });
    }

    const passwordHash = bcrypt.hashSync(password, 12);
    const { rows } = await query(
      'INSERT INTO admins (username, password_hash) VALUES ($1, $2) RETURNING id',
      [username, passwordHash]
    );

    res.status(201).json({
      message: `Admin account "${username}" created successfully.`,
      admin: { id: rows[0].id, username }
    });
  } catch (err) {
    res.status(500).json({ error: 'Failed to create admin account.' });
  }
});

// Delete another admin account
app.delete('/api/admin/admins/:id', requireAdminAuth, async (req, res) => {
  const targetId = Number(req.params.id);

  if (targetId === req.admin.id) {
    return res.status(400).json({
      error: 'You cannot delete your own currently logged-in admin account.'
    });
  }

  try {
    const targetRes = await query(
      'SELECT id, username FROM admins WHERE id = $1',
      [targetId]
    );
    if (targetRes.rows.length === 0) {
      return res.status(404).json({ error: 'Admin account not found.' });
    }

    const countRes = await query('SELECT COUNT(*)::int AS count FROM admins');
    if (countRes.rows[0].count <= 1) {
      return res.status(400).json({
        error: 'At least one admin account must remain in the system.'
      });
    }

    await query('DELETE FROM admins WHERE id = $1', [targetId]);
    res.json({
      message: `Admin account "${targetRes.rows[0].username}" removed.`
    });
  } catch (err) {
    res.status(500).json({ error: 'Failed to remove admin account.' });
  }
});

// ============================================================================
// Protected Admin Endpoints
// ============================================================================

// 3.3 Live Parity Check & Bracket Readiness Stats
app.get('/api/admin/team-stats', requireAdminAuth, async (req, res) => {
  try {
    const [activeTeamsRes, totalStudentsRes, unpairedStudentsRes, roundInfoRes] =
      await Promise.all([
        query('SELECT COUNT(*)::int AS count FROM teams WHERE is_active = TRUE'),
        query('SELECT COUNT(*)::int AS count FROM students'),
        query('SELECT COUNT(*)::int AS count FROM students WHERE team_id IS NULL'),
        query('SELECT MAX(round_number) AS max_round FROM matches')
      ]);

    const activeTeamCount = activeTeamsRes.rows[0].count;
    const totalStudents = totalStudentsRes.rows[0].count;
    const unpairedStudents = unpairedStudentsRes.rows[0].count;
    const currentRound = Number(roundInfoRes.rows[0].max_round) || 0;

    let pendingInCurrentRound = 0;
    let finishedInCurrentRound = 0;
    let currentRoundMatchCount = 0;
    let isFinalCompleted = false;

    if (currentRound > 0) {
      const roundStatsRes = await query(
        `
        SELECT
          COUNT(*)::int AS total,
          COALESCE(SUM(CASE WHEN status = 'PENDING' THEN 1 ELSE 0 END), 0)::int AS pending_count,
          COALESCE(SUM(CASE WHEN status = 'FINISHED' THEN 1 ELSE 0 END), 0)::int AS finished_count
        FROM matches
        WHERE round_number = $1
        `,
        [currentRound]
      );

      const roundStats = roundStatsRes.rows[0];
      currentRoundMatchCount = roundStats.total;
      pendingInCurrentRound = roundStats.pending_count;
      finishedInCurrentRound = roundStats.finished_count;

      const finalDoneRes = await query(
        "SELECT id FROM matches WHERE round_number = $1 AND stage_type = 'FINAL' AND status = 'FINISHED'",
        [currentRound]
      );
      isFinalCompleted = finalDoneRes.rows.length > 0;
    }

    const isEven = activeTeamCount >= 2 && activeTeamCount % 2 === 0;
    let parityStatus = '';
    let deficitOrSurplus = 0;

    if (activeTeamCount === 0) {
      parityStatus = 'No active teams formed yet. Pair registered students to build teams.';
      deficitOrSurplus = 2;
    } else if (activeTeamCount === 1) {
      parityStatus = 'Odd count (1 active team). Deficit: 1 more team required to reach minimum 2 teams.';
      deficitOrSurplus = 1;
    } else if (activeTeamCount % 2 !== 0) {
      parityStatus = `Odd count (${activeTeamCount} active teams). Surplus of 1 team (or deficit of 1 team): Add 1 team or eradicate 1 team to reach an even bracket.`;
      deficitOrSurplus = 1;
    } else {
      parityStatus = `Even bracket verified (${activeTeamCount} active teams -> ${activeTeamCount / 2} Round 1 matches). Ready for knockout generation.`;
      deficitOrSurplus = 0;
    }

    const canGenerateKnockout = currentRound === 0 && isEven;

    let canGenerateNextRound = false;
    let nextRoundMessage = '';

    if (currentRound > 0) {
      if (isFinalCompleted) {
        nextRoundMessage = 'Tournament Final is complete. Champion crowned!';
      } else if (pendingInCurrentRound > 0) {
        nextRoundMessage = `Round ${currentRound} has ${pendingInCurrentRound} pending match(es). Finish all matches to unlock Round ${currentRound + 1}.`;
      } else {
        const winnersCount = finishedInCurrentRound;
        if (winnersCount >= 2 && winnersCount % 2 === 0) {
          canGenerateNextRound = true;
          nextRoundMessage = `All ${finishedInCurrentRound} matches in Round ${currentRound} finished. Ready to generate Round ${currentRound + 1} (${winnersCount / 2} match(es)).`;
        } else {
          nextRoundMessage = `Round ${currentRound} produced an odd number of winners (${winnersCount}). An even number of advancing teams is required.`;
        }
      }
    }

    res.json({
      active_team_count: activeTeamCount,
      total_student_count: totalStudents,
      unpaired_student_count: unpairedStudents,
      is_even: isEven,
      deficit_or_surplus: deficitOrSurplus,
      parity_message: parityStatus,
      current_round: currentRound,
      current_round_match_count: currentRoundMatchCount,
      pending_in_current_round: pendingInCurrentRound,
      is_final_completed: isFinalCompleted,
      can_generate_knockout: canGenerateKnockout,
      can_generate_next_round: canGenerateNextRound,
      next_round_message: nextRoundMessage
    });
  } catch (err) {
    res.status(500).json({ error: 'Failed to load team stats.' });
  }
});

// Get all students (admin)
app.get('/api/admin/students', requireAdminAuth, async (req, res) => {
  try {
    const { rows } = await query(`
      SELECT s.id, s.generated_student_id, s.name, s.class_name, s.roll, s.mobile, s.team_id, s.created_at,
             t.team_name
      FROM students s
      LEFT JOIN teams t ON t.id = s.team_id
      ORDER BY s.id DESC
    `);

    res.json({ students: rows });
  } catch (err) {
    res.status(500).json({ error: 'Failed to load students.' });
  }
});

// 3.6 Edit student details to fix registration mistakes
app.put('/api/admin/students/:id', requireAdminAuth, async (req, res) => {
  const studentId = Number(req.params.id);
  const name = String(req.body.name || '').trim();
  const className = String(req.body.class_name || '').trim();
  const roll = String(req.body.roll || '').trim();
  const mobile = String(req.body.mobile || '').trim();

  if (!name || !className || !roll || !mobile) {
    return res.status(400).json({ error: 'Name, Class, Roll, and Mobile are required.' });
  }

  try {
    const existing = await query('SELECT * FROM students WHERE id = $1', [studentId]);
    if (existing.rows.length === 0) {
      return res.status(404).json({ error: 'Student not found.' });
    }

    const conflict = await query(
      'SELECT id, generated_student_id FROM students WHERE LOWER(TRIM(class_name)) = LOWER($1) AND LOWER(TRIM(roll)) = LOWER($2) AND id != $3',
      [className, roll, studentId]
    );

    if (conflict.rows.length > 0) {
      return res.status(409).json({
        error: `Another student (${conflict.rows[0].generated_student_id}) already has Class "${className}" and Roll "${roll}".`
      });
    }

    await query(
      'UPDATE students SET name = $1, class_name = $2, roll = $3, mobile = $4 WHERE id = $5',
      [name, className, roll, mobile, studentId]
    );

    const updated = await query(
      `
      SELECT s.*, t.team_name
      FROM students s
      LEFT JOIN teams t ON t.id = s.team_id
      WHERE s.id = $1
      `,
      [studentId]
    );

    res.json({ message: 'Student record updated.', student: updated.rows[0] });
  } catch (err) {
    res.status(500).json({ error: 'Failed to update student.' });
  }
});

// Unpaired students list
app.get('/api/admin/unpaired-students', requireAdminAuth, async (req, res) => {
  try {
    const { rows } = await query(`
      SELECT id, generated_student_id, name, class_name, roll, mobile, created_at
      FROM students
      WHERE team_id IS NULL
      ORDER BY class_name ASC, id ASC
    `);

    res.json({ unpaired_students: rows });
  } catch (err) {
    res.status(500).json({ error: 'Failed to load unpaired students.' });
  }
});

// 3.2 Algorithmic Same-Class Team Formation
app.post('/api/admin/generate-teams', requireAdminAuth, async (req, res) => {
  try {
    const outcome = await withTransaction(async (client) => {
      const unpairedRes = await client.query(
        'SELECT id, name, class_name, roll FROM students WHERE team_id IS NULL'
      );
      const unpaired = unpairedRes.rows;

      if (unpaired.length < 2) {
        const err = new Error('At least 2 unpaired students are required to form teams.');
        err.statusCode = 400;
        throw err;
      }

      const existingTeamRows = await client.query('SELECT team_name FROM teams');
      const usedNames = new Set(
        existingTeamRows.rows.map((r) => r.team_name.toLowerCase())
      );

      // Group dynamically by normalized class_name
      const classGroups = new Map();
      for (const student of unpaired) {
        const key = student.class_name.trim().toLowerCase();
        if (!classGroups.has(key)) {
          classGroups.set(key, {
            displayClassName: student.class_name.trim(),
            students: []
          });
        }
        classGroups.get(key).students.push(student);
      }

      const createdTeams = [];
      const leftoverStudents = [];

      for (const [, group] of classGroups.entries()) {
        const shuffled = fisherYatesShuffle(group.students);

        for (let i = 0; i + 1 < shuffled.length; i += 2) {
          const p1 = shuffled[i];
          const p2 = shuffled[i + 1];
          const teamName = generateUniqueTeamName(group.displayClassName, usedNames);

          const result = await client.query(
            'INSERT INTO teams (team_name, class_name, player1_id, player2_id, is_active) VALUES ($1, $2, $3, $4, TRUE) RETURNING id',
            [teamName, group.displayClassName, p1.id, p2.id]
          );
          const newTeamId = Number(result.rows[0].id);

          await client.query(
            'UPDATE students SET team_id = $1 WHERE id IN ($2, $3)',
            [newTeamId, p1.id, p2.id]
          );

          createdTeams.push({
            id: newTeamId,
            team_name: teamName,
            class_name: group.displayClassName,
            player1: p1,
            player2: p2
          });
        }

        if (shuffled.length % 2 === 1) {
          leftoverStudents.push(shuffled[shuffled.length - 1]);
        }
      }

      if (createdTeams.length === 0) {
        const err = new Error(
          'No same-class pairs could be formed (each class currently has at most 1 unpaired student). Use Manual / Wildcard Team Creation to pair remaining students.'
        );
        err.statusCode = 400;
        throw err;
      }

      return { createdTeams, leftoverStudents };
    });

    res.status(201).json({
      message: `Formed ${outcome.createdTeams.length} same-class team(s).`,
      created_teams: outcome.createdTeams,
      leftover_students: outcome.leftoverStudents
    });
  } catch (err) {
    res.status(err.statusCode || 500).json({
      error: err.message || 'Failed to generate same-class teams.'
    });
  }
});

// Get all teams for admin management
app.get('/api/admin/teams', requireAdminAuth, async (req, res) => {
  try {
    const { rows } = await query(`
      SELECT t.id, t.team_name, t.class_name, t.player1_id, t.player2_id, t.is_active,
             p1.name AS player1_name, p1.generated_student_id AS player1_code, p1.class_name AS player1_class,
             p2.name AS player2_name, p2.generated_student_id AS player2_code, p2.class_name AS player2_class,
             (SELECT COUNT(*)::int FROM matches m WHERE m.team1_id = t.id OR m.team2_id = t.id) AS match_count
      FROM teams t
      LEFT JOIN students p1 ON p1.id = t.player1_id
      LEFT JOIN students p2 ON p2.id = t.player2_id
      WHERE t.is_active = TRUE
      ORDER BY t.id DESC
    `);

    res.json({ teams: rows });
  } catch (err) {
    res.status(500).json({ error: 'Failed to load teams.' });
  }
});

// 3.3 Admin Add Team (Pair 2 unpaired students OR create wildcard entry)
app.post('/api/admin/teams', requireAdminAuth, async (req, res) => {
  const mode = req.body.mode || 'pair'; // 'pair' or 'wildcard'
  const customTeamName = String(req.body.team_name || '').trim();

  try {
    const team = await withTransaction(async (client) => {
      const existingTeamRows = await client.query('SELECT team_name FROM teams');
      const usedNames = new Set(
        existingTeamRows.rows.map((r) => r.team_name.toLowerCase())
      );

      let p1 = null;
      let p2 = null;
      let teamClass = '';

      if (mode === 'wildcard') {
        const className = String(req.body.class_name || '').trim();
        const player1Name = String(req.body.player1_name || '').trim();
        const player2Name = String(req.body.player2_name || '').trim();
        const mobile = String(req.body.mobile || '').trim();
        const existingPlayer1Id = req.body.existing_player1_id
          ? Number(req.body.existing_player1_id)
          : null;

        if (!className) {
          const err = new Error('Class name is required for a wildcard team.');
          err.statusCode = 400;
          throw err;
        }

        teamClass = className;

        const createWildcardStudent = async (studentName, tag) => {
          const rollCode = `WC-${Date.now().toString().slice(-5)}-${tag}`;
          const ins = await client.query(
            'INSERT INTO students (name, class_name, roll, mobile) VALUES ($1, $2, $3, $4) RETURNING id',
            [studentName, className, rollCode, mobile || 'N/A']
          );
          const id = Number(ins.rows[0].id);
          const genId = formatStudentId(id);
          await client.query(
            'UPDATE students SET generated_student_id = $1 WHERE id = $2',
            [genId, id]
          );
          const st = await client.query('SELECT * FROM students WHERE id = $1', [id]);
          return st.rows[0];
        };

        if (existingPlayer1Id) {
          const p1Res = await client.query(
            'SELECT * FROM students WHERE id = $1 AND team_id IS NULL',
            [existingPlayer1Id]
          );
          p1 = p1Res.rows[0];
          if (!p1) {
            const err = new Error('Selected unpaired student is not available.');
            err.statusCode = 400;
            throw err;
          }
          if (!player2Name) {
            const err = new Error('Wildcard partner name is required.');
            err.statusCode = 400;
            throw err;
          }
          p2 = await createWildcardStudent(player2Name, 'B');
        } else {
          if (!player1Name || !player2Name) {
            const err = new Error('Both wildcard player names are required.');
            err.statusCode = 400;
            throw err;
          }
          p1 = await createWildcardStudent(player1Name, 'A');
          p2 = await createWildcardStudent(player2Name, 'B');
        }
      } else {
        const player1Id = Number(req.body.player1_id);
        const player2Id = Number(req.body.player2_id);

        if (!player1Id || !player2Id || player1Id === player2Id) {
          const err = new Error('Select two distinct unpaired students.');
          err.statusCode = 400;
          throw err;
        }

        const [p1Res, p2Res] = await Promise.all([
          client.query('SELECT * FROM students WHERE id = $1 AND team_id IS NULL', [
            player1Id
          ]),
          client.query('SELECT * FROM students WHERE id = $1 AND team_id IS NULL', [
            player2Id
          ])
        ]);

        p1 = p1Res.rows[0];
        p2 = p2Res.rows[0];

        if (!p1 || !p2) {
          const err = new Error('One or both selected students are already assigned to a team.');
          err.statusCode = 400;
          throw err;
        }

        teamClass =
          p1.class_name.trim().toLowerCase() === p2.class_name.trim().toLowerCase()
            ? p1.class_name.trim()
            : `${p1.class_name.trim()} / ${p2.class_name.trim()}`;
      }

      let finalTeamName = customTeamName;
      if (finalTeamName) {
        if (usedNames.has(finalTeamName.toLowerCase())) {
          const err = new Error(`Team name "${finalTeamName}" already exists.`);
          err.statusCode = 409;
          throw err;
        }
      } else {
        finalTeamName = generateUniqueTeamName(teamClass, usedNames);
      }

      const result = await client.query(
        'INSERT INTO teams (team_name, class_name, player1_id, player2_id, is_active) VALUES ($1, $2, $3, $4, TRUE) RETURNING *',
        [finalTeamName, teamClass, p1.id, p2.id]
      );

      const createdTeam = result.rows[0];
      await client.query(
        'UPDATE students SET team_id = $1 WHERE id IN ($2, $3)',
        [createdTeam.id, p1.id, p2.id]
      );

      return createdTeam;
    });

    res.status(201).json({
      message: `Team "${team.team_name}" created successfully.`,
      team
    });
  } catch (err) {
    res.status(err.statusCode || 500).json({
      error: err.message || 'Failed to create team.'
    });
  }
});

// 3.3 Admin Eradicate Team
app.delete('/api/admin/teams/:id', requireAdminAuth, async (req, res) => {
  const teamId = Number(req.params.id);

  try {
    const removed = await withTransaction(async (client) => {
      const teamRes = await client.query('SELECT * FROM teams WHERE id = $1', [
        teamId
      ]);
      const team = teamRes.rows[0];
      if (!team) {
        const err = new Error('Team not found.');
        err.statusCode = 404;
        throw err;
      }

      const pendingRes = await client.query(
        "SELECT id FROM matches WHERE (team1_id = $1 OR team2_id = $1) AND status = 'PENDING'",
        [teamId]
      );

      if (pendingRes.rows.length > 0) {
        const err = new Error(
          'Cannot eradicate a team that has an active PENDING match. Finish or clear the match first.'
        );
        err.statusCode = 400;
        throw err;
      }

      // Free both students back to team_id = NULL
      await client.query('UPDATE students SET team_id = NULL WHERE team_id = $1', [
        teamId
      ]);

      const matchCountRes = await client.query(
        'SELECT COUNT(*)::int AS count FROM matches WHERE team1_id = $1 OR team2_id = $1',
        [teamId]
      );

      if (matchCountRes.rows[0].count > 0) {
        await client.query('UPDATE teams SET is_active = FALSE WHERE id = $1', [
          teamId
        ]);
      } else {
        await client.query('DELETE FROM teams WHERE id = $1', [teamId]);
      }

      return team;
    });

    res.json({
      message: `Team "${removed.team_name}" eradicated and players returned to unpaired pool.`
    });
  } catch (err) {
    res.status(err.statusCode || 500).json({
      error: err.message || 'Failed to eradicate team.'
    });
  }
});

// 3.4 Cross-Class Knockout Matchmaking & Round Progression
app.post('/api/admin/generate-matches', requireAdminAuth, async (req, res) => {
  try {
    const outcome = await withTransaction(async (client) => {
      const roundInfo = await client.query(
        'SELECT MAX(round_number) AS max_round FROM matches'
      );
      const currentRound = Number(roundInfo.rows[0].max_round) || 0;

      let candidateTeams = [];
      let targetRound = 1;

      if (currentRound === 0) {
        const teamsRes = await client.query(
          'SELECT id, team_name, class_name FROM teams WHERE is_active = TRUE'
        );
        candidateTeams = teamsRes.rows;

        if (candidateTeams.length < 2 || candidateTeams.length % 2 !== 0) {
          const err = new Error(
            `Cannot generate knockout fixtures: Active team count is ${candidateTeams.length}. An even number of at least 2 active teams is required.`
          );
          err.statusCode = 400;
          throw err;
        }

        targetRound = 1;
      } else {
        const pendingRes = await client.query(
          "SELECT COUNT(*)::int AS count FROM matches WHERE round_number = $1 AND status = 'PENDING'",
          [currentRound]
        );

        if (pendingRes.rows[0].count > 0) {
          const err = new Error(
            `Cannot generate next round: ${pendingRes.rows[0].count} match(es) in Round ${currentRound} are still PENDING.`
          );
          err.statusCode = 400;
          throw err;
        }

        const finalRes = await client.query(
          "SELECT id FROM matches WHERE round_number = $1 AND stage_type = 'FINAL' AND status = 'FINISHED'",
          [currentRound]
        );

        if (finalRes.rows.length > 0) {
          const err = new Error('The tournament FINAL has already been completed.');
          err.statusCode = 400;
          throw err;
        }

        const winnersRes = await client.query(
          `
          SELECT t.id, t.team_name, t.class_name
          FROM matches m
          JOIN teams t ON t.id = m.winner_team_id
          WHERE m.round_number = $1 AND m.status = 'FINISHED'
          ORDER BY m.id ASC
          `,
          [currentRound]
        );
        candidateTeams = winnersRes.rows;

        if (candidateTeams.length < 2 || candidateTeams.length % 2 !== 0) {
          const err = new Error(
            `Round ${currentRound} produced ${candidateTeams.length} winner(s). An even number of advancing teams is required to pair Round ${currentRound + 1}.`
          );
          err.statusCode = 400;
          throw err;
        }

        targetRound = currentRound + 1;
      }

      // Cross-Class Shuffle
      const shuffledTeams = fisherYatesShuffle(candidateTeams);
      const matchCount = shuffledTeams.length / 2;
      const stageType = determineStageType(matchCount);

      const createdMatches = [];
      for (let i = 0; i < shuffledTeams.length; i += 2) {
        const t1 = shuffledTeams[i];
        const t2 = shuffledTeams[i + 1];
        const result = await client.query(
          `
          INSERT INTO matches (round_number, stage_type, team1_id, team2_id, status)
          VALUES ($1, $2, $3, $4, 'PENDING')
          RETUR id
          `,
          [targetRound, stageType, t1.id, t2.id]
        );

        createdMatches.push({
          id: Number(result.rows[0].id),
          round_number: targetRound,
          stage_type: stageType,
          team1: t1,
          team2: t2,
          status: 'PENDING'
        });
      }

      return { targetRound, stageType, createdMatches };
    });

    res.status(201).json({
      message: `Generated ${outcome.createdMatches.length} match(es) for Round ${outcome.targetRound} (${outcome.stageType}).`,
      round_number: outcome.targetRound,
      stage_type: outcome.stageType,
      matches: outcome.createdMatches
    });
  } catch (err) {
    res.status(err.statusCode || 500).json({
      error: err.message || 'Failed to generate matches.'
    });
  }
});

// 3.5 Admin Score Submission
app.put('/api/admin/matches/:id/result', requireAdminAuth, async (req, res) => {
  const matchId = Number(req.params.id);
  const team1Score = String(req.body.team1_score || '').trim();
  const team2Score = String(req.body.team2_score || '').trim();
  const winnerTeamId = Number(req.body.winner_team_id);

  if (!team1Score || !team2Score || !winnerTeamId) {
    return res.status(400).json({
      error: 'Team 1 score, Team 2 score, and Winner selection are all required.'
    });
  }

  try {
    const matchRes = await query('SELECT * FROM matches WHERE id = $1', [matchId]);
    const match = matchRes.rows[0];
    if (!match) {
      return res.status(404).json({ error: 'Match not found.' });
    }

    if (winnerTeamId !== match.team1_id && winnerTeamId !== match.team2_id) {
      return res.status(400).json({
        error: 'Winner must be one of the two competing teams in this match.'
      });
    }

    const laterRoundRes = await query(
      'SELECT id FROM matches WHERE round_number > $1 LIMIT 1',
      [match.round_number]
    );
    if (
      laterRoundRes.rows.length > 0 &&
      match.winner_team_id &&
      match.winner_team_id !== winnerTeamId
    ) {
      return res.status(400).json({
        error: 'Cannot change match winner after subsequent round fixtures have been generated.'
      });
    }

    await query(
      `
      UPDATE matches
      SET team1_score = $1, team2_score = $2, winner_team_id = $3, status = 'FINISHED'
      WHERE id = $4
      `,
      [team1Score, team2Score, winnerTeamId, matchId]
    );

    const updatedMatchRes = await query(
      `
      SELECT m.*, t1.team_name AS team1_name, t2.team_name AS team2_name, tw.team_name AS winner_team_name
      FROM matches m
      JOIN teams t1 ON t1.id = m.team1_id
      JOIN teams t2 ON t2.id = m.team2_id
      LEFT JOIN teams tw ON tw.id = m.winner_team_id
      WHERE m.id = $1
      `,
      [matchId]
    );

    res.json({
      message: 'Match result recorded.',
      match: updatedMatchRes.rows[0]
    });
  } catch (err) {
    res.status(500).json({ error: 'Failed to record match result.' });
  }
});

// 3.6 Admin Inquiries Queue
app.get('/api/admin/inquiries', requireAdminAuth, async (req, res) => {
  try {
    const { rows } = await query(`
      SELECT id, student_reference, mobile, description, status, admin_reply, created_at
      FROM inquiries
      ORDER BY CASE WHEN status = 'UNRESOLVED' THEN 0 ELSE 1 END ASC, created_at DESC
    `);

    res.json({ inquiries: rows });
  } catch (err) {
    res.status(500).json({ error: 'Failed to load inquiries.' });
  }
});

app.put('/api/admin/inquiries/:id', requireAdminAuth, async (req, res) => {
  const inquiryId = Number(req.params.id);
  const status = String(req.body.status || 'RESOLVED').trim().toUpperCase();
  const adminReply = String(req.body.admin_reply || '').trim();

  if (!['UNRESOLVED', 'RESOLVED'].includes(status)) {
    return res.status(400).json({ error: 'Invalid status value.' });
  }

  try {
    const existing = await query('SELECT id FROM inquiries WHERE id = $1', [
      inquiryId
    ]);
    if (existing.rows.length === 0) {
      return res.status(404).json({ error: 'Inquiry not found.' });
    }

    const updated = await query(
      'UPDATE inquiries SET status = $1, admin_reply = $2 WHERE id = $3 RETURNING *',
      [status, adminReply || null, inquiryId]
    );

    res.json({
      message: `Inquiry marked as ${status}.`,
      inquiry: updated.rows[0]
    });
  } catch (err) {
    res.status(500).json({ error: 'Failed to update inquiry.' });
  }
});

// ============================================================================
// Start Server After Database Schema Initialization
// ============================================================================

initializeDatabase()
  .then(() => {
    app.listen(PORT, () => {
      console.log(`Badminton Tournament Server running on http://localhost:${PORT}`);
    });
  })
  .catch((err) => {
    console.error('Database initialization failed:', err);
    process.exit(1);
  });