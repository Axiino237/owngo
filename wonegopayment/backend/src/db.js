const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { Pool } = require('pg');
const {
  findDuplicateRide,
  buildDriverReconciliation,
  buildMonthlyRevenue,
  buildYearlyRevenue,
  buildDailyRevenue,
  buildSalesSummary,
  normalizePeriodFilter,
  matchesPeriodFilter,
  getLocalDateKey
} = require('./reconciliation');
const { hashPin } = require('./auth');
const { encryptField, decryptField } = require('./cryptoVault');

const DATA_DIR = path.join(__dirname, '..', 'data');
const STORE_PATH = path.join(DATA_DIR, 'store.json');
const DEFAULT_RULES_PATH = path.join(__dirname, 'parserRules.json');
const INIT_SQL_PATH = path.join(__dirname, '..', 'db', 'init.sql');

function normalizePhoneDigits(raw) {
  const digits = String(raw || '').replace(/\D/g, '');
  return digits.length >= 10 ? digits.slice(-10) : '';
}

function loadDefaultRules() {
  return JSON.parse(fs.readFileSync(DEFAULT_RULES_PATH, 'utf8'));
}

function createDefaultDriverAccounts() {
  return {};
}

function createDefaultAdminAccounts() {
  const nowIso = new Date().toISOString();
  return {
    'info@owngo.in': {
      email: 'info@owngo.in',
      name: 'Owngo Admin',
      passwordHash: hashPin('Admin@123'),
      isActive: true,
      createdAt: nowIso
    },
    'axiino237@gmail.com': {
      email: 'axiino237@gmail.com',
      name: 'Axiino Admin',
      passwordHash: hashPin('login@123'),
      isActive: true,
      createdAt: nowIso
    }
  };
}

function paginateSlice(items, page = 1, limit = 25) {
  const safeLimit = Math.min(100, Math.max(1, Number(limit) || 25));
  const safePage = Math.max(1, Number(page) || 1);
  const total = items.length;
  const totalPages = Math.max(1, Math.ceil(total / safeLimit));
  const clampedPage = Math.min(safePage, totalPages);
  const offset = (clampedPage - 1) * safeLimit;
  return {
    items: items.slice(offset, offset + safeLimit),
    total,
    page: clampedPage,
    limit: safeLimit,
    totalPages,
    hasMore: clampedPage < totalPages
  };
}

function buildSqlPeriodFilter(filters = {}, dateExpr, params, tz = (process.env.APP_TIMEZONE || 'Asia/Kolkata')) {
  const norm = normalizePeriodFilter(filters);
  const todayKey = getLocalDateKey(Date.now());
  const clauses = [];
  if (norm.period === 'TODAY') {
    params.push(todayKey);
    clauses.push(`${dateExpr} = $${params.length}`);
  } else if (norm.period === 'DATE' && norm.date) {
    params.push(norm.date);
    clauses.push(`${dateExpr} = $${params.length}`);
  } else if (norm.period === 'MONTH' && norm.month && norm.month !== 'ALL') {
    params.push(`${norm.month}-%`);
    clauses.push(`${dateExpr} LIKE $${params.length}`);
  } else if (norm.period === 'YEAR' && norm.year && norm.year !== 'ALL') {
    params.push(`${norm.year}-%`);
    clauses.push(`${dateExpr} LIKE $${params.length}`);
  } else if (norm.period === 'RANGE') {
    if (norm.from) {
      params.push(norm.from);
      clauses.push(`${dateExpr} >= $${params.length}`);
    }
    if (norm.to) {
      params.push(norm.to);
      clauses.push(`${dateExpr} <= $${params.length}`);
    }
  }
  return { norm, todayKey, clauses };
}

function createEmptyStore() {
  return {
    rides: [],
    drivers: {},
    driverAccounts: createDefaultDriverAccounts(),
    adminAccounts: createDefaultAdminAccounts(),
    cashCollections: [],
    tamperAlerts: [],
    debugDumps: [],
    parserRules: loadDefaultRules()
  };
}

function buildDriverTripSummary(driverId, account, rides) {
  const todayKey = getLocalDateKey(Date.now());
  const driverRides = rides.filter(
    (r) => r.driverId === driverId && r.status !== 'UNPARSED_RIDE_END'
  );

  let todayTripCount = 0;
  let todayUpiPaidInr = 0;
  let todayCashInr = 0;
  let todayCashDepositedInr = 0;
  let todayEarningsInr = 0;
  let cashInHandInr = 0;
  let totalUpiPaidInr = 0;
  let totalCashDepositedInr = 0;
  let totalEarningsInr = 0;
  const todayTrips = [];
  const recentTrips = [];

  for (const ride of driverRides) {
    const amt = Number(ride.amountInr || 0);
    const settledDateRef = ride.paidAt || ride.cashLoggedAt || ride.createdAt;
    const isToday = getLocalDateKey(settledDateRef) === todayKey || getLocalDateKey(ride.createdAt) === todayKey;
    const isPaid = ride.status === 'PAID';
    const isCashInHand = ride.status === 'CASH_COLLECTED_LOGGED';
    const isDeposited = ride.status === 'CASH_DEPOSITED';
    const isSettled = isPaid || isCashInHand || isDeposited;

    const tripItem = {
      rideEventId: ride.rideEventId,
      rideApp: ride.rideApp,
      amountInr: amt,
      status: ride.status,
      provider: ride.provider || 'upi_fallback',
      razorpayPaymentId: ride.razorpayPaymentId ? decryptField(ride.razorpayPaymentId) : null,
      createdAt: ride.createdAt,
      paidAt: ride.paidAt || null
    };

    if (isSettled) {
      totalEarningsInr = Number((totalEarningsInr + amt).toFixed(2));
      if (isPaid) totalUpiPaidInr = Number((totalUpiPaidInr + amt).toFixed(2));
      if (isCashInHand) cashInHandInr = Number((cashInHandInr + amt).toFixed(2));
      if (isDeposited) totalCashDepositedInr = Number((totalCashDepositedInr + amt).toFixed(2));
      if (recentTrips.length < 40) {
        recentTrips.push(tripItem);
      }
    }

    if (isToday && isSettled) {
      todayTripCount += 1;
      todayEarningsInr = Number((todayEarningsInr + amt).toFixed(2));
      if (isPaid) {
        todayUpiPaidInr = Number((todayUpiPaidInr + amt).toFixed(2));
      } else if (isCashInHand) {
        todayCashInr = Number((todayCashInr + amt).toFixed(2));
      } else if (isDeposited) {
        todayCashDepositedInr = Number((todayCashDepositedInr + amt).toFixed(2));
      }
      todayTrips.push(tripItem);
    }
  }

  return {
    driver: {
      driverId,
      driverName: account?.driverName || driverId,
      vehicleNumber: account?.vehicleNumber || '-',
      phoneNumber: account?.phoneNumber || ''
    },
    todayTripCount,
    todayUpiPaidInr,
    todayCashInr,
    todayCashDepositedInr,
    todayEarningsInr,
    cashInHandInr,
    totalUpiPaidInr,
    totalCashDepositedInr,
    totalEarningsInr,
    todayTrips,
    recentTrips
  };
}

class JsonStore {
  constructor(storePath = STORE_PATH) {
    this.storePath = storePath;
    this.state = this._load();
  }

  async init() {
    return this;
  }

  async close() {}

  _load() {
    const dir = path.dirname(this.storePath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    if (!fs.existsSync(this.storePath)) {
      const initial = createEmptyStore();
      this._writeAtomic(initial);
      return initial;
    }
    try {
      const parsed = JSON.parse(fs.readFileSync(this.storePath, 'utf8'));
      if (!parsed.parserRules) {
        parsed.parserRules = loadDefaultRules();
      }
      if (!parsed.driverAccounts || Object.keys(parsed.driverAccounts).length === 0) {
        parsed.driverAccounts = createDefaultDriverAccounts();
      }
      if (!parsed.adminAccounts || Object.keys(parsed.adminAccounts).length === 0) {
        parsed.adminAccounts = createDefaultAdminAccounts();
      }
      if (!parsed.adminPasswordResets || typeof parsed.adminPasswordResets !== 'object') {
        parsed.adminPasswordResets = {};
      }
      if (!Array.isArray(parsed.cashCollections)) {
        parsed.cashCollections = [];
      }
      return parsed;
    } catch {
      const initial = createEmptyStore();
      this._writeAtomic(initial);
      return initial;
    }
  }

  _writeAtomic(data) {
    const tmp = `${this.storePath}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
    fs.renameSync(tmp, this.storePath);
  }

  save() {
    this._writeAtomic(this.state);
  }

  async getParserRules() {
    return this.state.parserRules;
  }

  async saveParserRules(updatedRules) {
    this.state.parserRules = updatedRules;
    this.save();
  }

  async getAdminAccount(email) {
    const key = String(email || '').trim().toLowerCase();
    return this.state.adminAccounts?.[key] || null;
  }

  async listAdminAccounts() {
    return Object.values(this.state.adminAccounts || {})
      .map((a) => ({
        email: a.email,
        name: a.name || a.email,
        isActive: a.isActive !== false,
        createdAt: a.createdAt || null
      }))
      .sort((a, b) => a.email.localeCompare(b.email));
  }

  async upsertAdminAccount({ email, originalEmail, name, passwordHash, isActive = true }) {
    const key = String(email || '').trim().toLowerCase();
    const prevKey = String(originalEmail || '').trim().toLowerCase();
    if (!key) throw new Error('Admin email is required');
    if (!this.state.adminAccounts) this.state.adminAccounts = {};

    if (prevKey && prevKey !== key) {
      const prevExisting = this.state.adminAccounts[prevKey];
      if (!prevExisting) {
        throw Object.assign(new Error('Original admin account not found'), { statusCode: 404 });
      }
      if (this.state.adminAccounts[key]) {
        throw Object.assign(new Error(`Admin email ${key} already exists`), { statusCode: 409 });
      }
      const record = {
        email: key,
        name: String(name || prevExisting.name || 'Admin').trim(),
        passwordHash: passwordHash || prevExisting.passwordHash,
        isActive: Boolean(isActive),
        createdAt: prevExisting.createdAt || new Date().toISOString()
      };
      this.state.adminAccounts[key] = record;
      delete this.state.adminAccounts[prevKey];
      if (this.state.adminPasswordResets?.[prevKey]) {
        delete this.state.adminPasswordResets[prevKey];
      }
      for (const c of this.state.cashCollections || []) {
        if (String(c.collectedByEmail || '').trim().toLowerCase() === prevKey) {
          c.collectedByEmail = key;
          c.collectedByName = record.name;
        }
      }
      for (const r of this.state.rides || []) {
        if (String(r.cashCollectedByEmail || '').trim().toLowerCase() === prevKey) {
          r.cashCollectedByEmail = key;
          r.cashCollectedByName = record.name;
        }
      }
      this.save();
      return { email: record.email, name: record.name, isActive: record.isActive, createdAt: record.createdAt };
    }

    const existing = this.state.adminAccounts[key];
    const record = {
      email: key,
      name: String(name || existing?.name || 'Admin').trim(),
      passwordHash: passwordHash || existing?.passwordHash,
      isActive: Boolean(isActive),
      createdAt: existing?.createdAt || new Date().toISOString()
    };
    if (!record.passwordHash) throw new Error('Password is required for new admin');
    this.state.adminAccounts[key] = record;
    this.save();
    return { email: record.email, name: record.name, isActive: record.isActive, createdAt: record.createdAt };
  }

  async deleteAdminAccount(email) {
    const key = String(email || '').trim().toLowerCase();
    if (!this.state.adminAccounts?.[key]) return { deleted: false, reason: 'Admin not found' };
    const activeCount = Object.values(this.state.adminAccounts).filter((a) => a.isActive !== false).length;
    if (activeCount <= 1 && this.state.adminAccounts[key].isActive !== false) {
      return { deleted: false, reason: 'Cannot remove the last active admin' };
    }
    delete this.state.adminAccounts[key];
    this.save();
    return { deleted: true, email: key };
  }

  async saveAdminPasswordReset({ email, otpHash, expiresAt }) {
    const key = String(email || '').trim().toLowerCase();
    if (!this.state.adminPasswordResets) this.state.adminPasswordResets = {};
    this.state.adminPasswordResets[key] = {
      email: key,
      otpHash,
      attempts: 0,
      expiresAt,
      createdAt: new Date().toISOString()
    };
    this.save();
    return this.state.adminPasswordResets[key];
  }

  async getAdminPasswordReset(email) {
    const key = String(email || '').trim().toLowerCase();
    return this.state.adminPasswordResets?.[key] || null;
  }

  async incrementAdminResetAttempts(email) {
    const key = String(email || '').trim().toLowerCase();
    const rec = this.state.adminPasswordResets?.[key];
    if (!rec) return null;
    rec.attempts = Number(rec.attempts || 0) + 1;
    this.save();
    return rec;
  }

  async clearAdminPasswordReset(email) {
    const key = String(email || '').trim().toLowerCase();
    if (this.state.adminPasswordResets?.[key]) {
      delete this.state.adminPasswordResets[key];
      this.save();
    }
  }

  async getDriverAccount(driverId) {
    return this.state.driverAccounts?.[driverId] || null;
  }

  async findDriverAccountByLogin(identifier) {
    const raw = String(identifier || '').trim();
    if (!raw) return null;
    const direct = this.state.driverAccounts?.[raw];
    if (direct) return direct;
    const targetDigits = normalizePhoneDigits(raw);
    for (const acc of Object.values(this.state.driverAccounts || {})) {
      if (!acc) continue;
      if (acc.phoneNumber && acc.phoneNumber.trim() === raw) return acc;
      if (targetDigits && normalizePhoneDigits(acc.phoneNumber) === targetDigits) return acc;
    }
    return null;
  }

  async upsertDriverAccount({ driverId, originalDriverId, driverName, vehicleNumber, phoneNumber, pinHash }) {
    if (!this.state.driverAccounts) this.state.driverAccounts = {};
    const targetId = String(driverId || '').trim();
    const prevId = String(originalDriverId || '').trim();
    if (!targetId) throw new Error('driverId is required');

    if (prevId && prevId !== targetId) {
      const prevExisting = this.state.driverAccounts[prevId];
      if (!prevExisting) {
        throw Object.assign(new Error('Original driver account not found'), { statusCode: 404 });
      }
      if (this.state.driverAccounts[targetId]) {
        throw Object.assign(new Error(`Driver ID ${targetId} already exists`), { statusCode: 409 });
      }
      const record = {
        driverId: targetId,
        driverName: driverName || prevExisting.driverName || targetId,
        vehicleNumber: vehicleNumber || prevExisting.vehicleNumber || '-',
        phoneNumber: phoneNumber !== undefined ? String(phoneNumber || '').trim() : (prevExisting.phoneNumber || ''),
        pinHash: pinHash || prevExisting.pinHash || hashPin('1234'),
        createdAt: prevExisting.createdAt || new Date().toISOString()
      };
      this.state.driverAccounts[targetId] = record;
      delete this.state.driverAccounts[prevId];
      if (this.state.drivers?.[prevId]) {
        this.state.drivers[targetId] = {
          ...this.state.drivers[prevId],
          driverId: targetId,
          driverName: record.driverName,
          vehicleNumber: record.vehicleNumber
        };
        delete this.state.drivers[prevId];
      }
      for (const r of this.state.rides || []) {
        if (r.driverId === prevId) r.driverId = targetId;
      }
      for (const c of this.state.cashCollections || []) {
        if (c.driverId === prevId) {
          c.driverId = targetId;
          c.driverName = record.driverName;
        }
      }
      for (const a of this.state.tamperAlerts || []) {
        if (a.driverId === prevId) a.driverId = targetId;
      }
      for (const d of this.state.debugDumps || []) {
        if (d.driverId === prevId) d.driverId = targetId;
      }
      this.save();
      return record;
    }

    const existing = this.state.driverAccounts[targetId];
    const record = {
      driverId: targetId,
      driverName: driverName || existing?.driverName || targetId,
      vehicleNumber: vehicleNumber || existing?.vehicleNumber || '-',
      phoneNumber: phoneNumber !== undefined ? String(phoneNumber || '').trim() : (existing?.phoneNumber || ''),
      pinHash: pinHash || existing?.pinHash || hashPin('1234'),
      createdAt: existing?.createdAt || new Date().toISOString()
    };
    this.state.driverAccounts[targetId] = record;
    if (this.state.drivers?.[targetId]) {
      this.state.drivers[targetId].driverName = record.driverName;
      this.state.drivers[targetId].vehicleNumber = record.vehicleNumber;
    }
    this.save();
    return record;
  }

  async getDriverSummary(driverId) {
    const account = await this.getDriverAccount(driverId);
    return buildDriverTripSummary(driverId, account, this.state.rides);
  }

  async findDuplicateRide(params) {
    return findDuplicateRide(this.state.rides, params);
  }

  async addRideDetectionLayer(rideEventId, detectionLayer) {
    const existing = this.state.rides.find((r) => r.rideEventId === rideEventId);
    if (!existing) return null;
    if (!existing.detectedByLayers.includes(detectionLayer)) {
      existing.detectedByLayers.push(detectionLayer);
      existing.confidence = 'HIGH_MULTI_LAYER';
      this.save();
    }
    return existing;
  }

  async insertRide(rideRecord) {
    const stored = {
      ...rideRecord,
      rawSnippet: encryptField(rideRecord.rawSnippet || ''),
      upiString: rideRecord.upiString ? encryptField(rideRecord.upiString) : null,
      razorpayPaymentId: rideRecord.razorpayPaymentId ? encryptField(rideRecord.razorpayPaymentId) : null
    };
    this.state.rides.unshift(stored);
    this.save();
    return decryptRide(stored);
  }

  async getRideById(rideEventId) {
    return decryptRide(this.state.rides.find((r) => r.rideEventId === rideEventId) || null);
  }

  async markRidePaid({ rideEventId, qrId, razorpayPaymentId }) {
    const ride = this.state.rides.find(
      (r) => (rideEventId && r.rideEventId === rideEventId) || (qrId && r.qrId === qrId)
    );
    if (ride) {
      ride.status = 'PAID';
      if (razorpayPaymentId) {
        ride.razorpayPaymentId = encryptField(razorpayPaymentId);
      }
      ride.paidAt = ride.paidAt || new Date().toISOString();
      this.save();
    }
    return decryptRide(ride || null);
  }

  async markRideCash(rideEventId) {
    const ride = this.state.rides.find((r) => r.rideEventId === rideEventId);
    if (!ride) return null;
    if (ride.status === 'PENDING_PAYMENT') {
      ride.status = 'CASH_COLLECTED_LOGGED';
      ride.provider = 'manual_cash';
      ride.cashLoggedAt = new Date().toISOString();
      this.save();
    }
    return ride;
  }

  async cancelPendingRide(rideEventId) {
    const ride = this.state.rides.find((r) => r.rideEventId === rideEventId);
    if (!ride) return null;
    if (ride.status === 'PENDING_PAYMENT') {
      ride.status = 'CANCELLED';
      this.save();
    }
    return decryptRide(ride);
  }

  async failPendingRide({ rideEventId, qrId }) {
    const ride = this.state.rides.find(
      (r) => (rideEventId && r.rideEventId === rideEventId) || (qrId && r.qrId === qrId)
    );
    if (!ride) return null;
    if (ride.status === 'PENDING_PAYMENT') {
      ride.status = 'FAILED';
      this.save();
    }
    return decryptRide(ride);
  }

  async listPendingRides({ driverId = null, onlyExpiredBeforeIso = null } = {}) {
    const cutoffMs = onlyExpiredBeforeIso ? new Date(onlyExpiredBeforeIso).getTime() : null;
    return (this.state.rides || [])
      .filter((r) => {
        if (r.status !== 'PENDING_PAYMENT') return false;
        if (driverId && r.driverId !== driverId) return false;
        if (cutoffMs !== null) {
          const expMs = r.expiresAt
            ? new Date(r.expiresAt).getTime()
            : (new Date(r.createdAt).getTime() + 5 * 60 * 1000);
          return !Number.isNaN(expMs) && expMs <= cutoffMs;
        }
        return true;
      })
      .map(decryptRide);
  }

  async adminSetRideStatus(rideEventId, status) {
    const ride = this.state.rides.find((r) => r.rideEventId === rideEventId);
    if (!ride) return null;
    ride.status = status;
    const nowIso = new Date().toISOString();
    if (status === 'PAID' && !ride.paidAt) ride.paidAt = nowIso;
    if (status === 'CASH_COLLECTED_LOGGED' && !ride.cashLoggedAt) ride.cashLoggedAt = nowIso;
    if (status === 'CASH_DEPOSITED' && !ride.cashDepositedAt) ride.cashDepositedAt = nowIso;
    this.save();
    return ride;
  }

  async collectDriverCash(driverId, { collectedByEmail = '', collectedByName = 'Admin' } = {}) {
    const nowIso = new Date().toISOString();
    const collectedDate = getLocalDateKey(nowIso);
    let collectedAmount = 0;
    let ridesCount = 0;
    for (const ride of this.state.rides) {
      if (ride.driverId === driverId && ride.status === 'CASH_COLLECTED_LOGGED') {
        ride.status = 'CASH_DEPOSITED';
        ride.cashDepositedAt = nowIso;
        ride.cashCollectedByEmail = collectedByEmail;
        ride.cashCollectedByName = collectedByName;
        collectedAmount = Number((collectedAmount + Number(ride.amountInr || 0)).toFixed(2));
        ridesCount += 1;
      }
    }
    let collectionRecord = null;
    if (ridesCount > 0) {
      const drv = await this.getDriverAccount(driverId);
      collectionRecord = {
        id: `CC_${Date.now()}_${crypto.randomBytes(3).toString('hex').toUpperCase()}`,
        driverId,
        driverName: drv?.driverName || this.state.drivers?.[driverId]?.driverName || driverId,
        amountInr: collectedAmount,
        ridesCount,
        collectedByEmail,
        collectedByName,
        collectedDate,
        collectedAt: nowIso
      };
      if (!Array.isArray(this.state.cashCollections)) this.state.cashCollections = [];
      this.state.cashCollections.unshift(collectionRecord);
      this.save();
    }
    return { driverId, collectedAmount, ridesCount, collectedAt: nowIso, collectedByEmail, collectedByName, collection: collectionRecord };
  }

  async upsertDriverHeartbeat(driverRecord, tamperAlert = null) {
    this.state.drivers[driverRecord.driverId] = driverRecord;
    if (tamperAlert) {
      this.state.tamperAlerts.unshift(tamperAlert);
      this.state.tamperAlerts = this.state.tamperAlerts.slice(0, 100);
    }
    this.save();
  }

  async insertDebugDump(dumpRecord) {
    this.state.debugDumps.unshift(dumpRecord);
    this.state.debugDumps = this.state.debugDumps.slice(0, 25);
    this.save();
  }

  async getDashboardData(heartbeatTimeoutMinutes = 5, filters = {}) {
    const accountsById = this.state.driverAccounts || {};
    const driversMap = this.state.drivers || {};
    const rides = (this.state.rides || []).map(decryptRide);
    const adminAccounts = await this.listAdminAccounts();
    return assembleDashboardPayload({
      accountsById,
      driversMap,
      rides,
      cashCollections: this.state.cashCollections || [],
      adminAccounts,
      tamperAlerts: this.state.tamperAlerts || [],
      debugDumps: this.state.debugDumps || [],
      parserRules: this.state.parserRules,
      heartbeatTimeoutMinutes,
      filters
    });
  }

  async getAdminRidesPage({ period = 'ALL', date = '', month = 'ALL', year = 'ALL', from = '', to = '', driverId = 'ALL', status = 'ALL', q = '', page = 1, limit = 25 } = {}) {
    const accountsById = this.state.driverAccounts || {};
    const todayKey = getLocalDateKey(Date.now());
    const normFilter = normalizePeriodFilter({ period, date, month, year, from, to });
    const search = String(q || '').trim().toLowerCase();
    const statusF = String(status || 'ALL').trim().toUpperCase();
    const drvF = String(driverId || 'ALL').trim();

    const filtered = (this.state.rides || [])
      .map(decryptRide)
      .filter((r) => {
        if (r.status === 'UNPARSED_RIDE_END') return false;
        if (drvF !== 'ALL' && r.driverId !== drvF) return false;
        if (statusF !== 'ALL' && r.status !== statusF) return false;
        if (!matchesPeriodFilter(r, normFilter, todayKey)) return false;
        if (search) {
          const dName = accountsById[r.driverId]?.driverName || '';
          const hay = `${r.rideEventId} ${r.driverId} ${dName} ${r.razorpayPaymentId || ''} ${r.provider || ''} ${r.amountInr} ${r.status}`.toLowerCase();
          if (!hay.includes(search)) return false;
        }
        return true;
      })
      .map((r) => ({ ...r, driverName: accountsById[r.driverId]?.driverName || r.driverId }));

    return paginateSlice(filtered, page, limit);
  }

  async getAdminCollectionsPage({ period = 'ALL', date = '', month = 'ALL', year = 'ALL', from = '', to = '', driverId = 'ALL', q = '', page = 1, limit = 25 } = {}) {
    const todayKey = getLocalDateKey(Date.now());
    const normFilter = normalizePeriodFilter({ period, date, month, year, from, to });
    const search = String(q || '').trim().toLowerCase();
    const drvF = String(driverId || 'ALL').trim();

    const filtered = (this.state.cashCollections || []).filter((c) => {
      if (drvF !== 'ALL' && c.driverId !== drvF) return false;
      if (!matchesPeriodFilter({ createdAt: c.collectedAt || c.collectedDate }, normFilter, todayKey)) return false;
      if (search) {
        const hay = `${c.driverId} ${c.driverName || ''} ${c.collectedByName || ''} ${c.collectedByEmail || ''} ${c.collectedDate || ''} ${c.amountInr}`.toLowerCase();
        if (!hay.includes(search)) return false;
      }
      return true;
    });

    return paginateSlice(filtered, page, limit);
  }

  async getDriverTripsPage({ driverId, mode = 'ALL', q = '', page = 1, limit = 20 } = {}) {
    const m = String(mode || 'ALL').trim().toUpperCase();
    const search = String(q || '').trim().toLowerCase();
    const settledStatuses = new Set(['PAID', 'CASH_COLLECTED_LOGGED', 'CASH_DEPOSITED']);
    const list = (this.state.rides || [])
      .filter((r) => {
        if (r.driverId !== driverId || !settledStatuses.has(r.status)) return false;
        if (m === 'UPI' && r.status !== 'PAID') return false;
        if (m === 'CASH' && r.status !== 'CASH_COLLECTED_LOGGED' && r.status !== 'CASH_DEPOSITED') return false;
        return true;
      })
      .map(decryptRide)
      .filter((r) => {
        if (!search) return true;
        const hay = `${r.rideEventId} ${r.rideApp || ''} ${r.razorpayPaymentId || ''} ${r.amountInr} ${r.status}`.toLowerCase();
        return hay.includes(search);
      })
      .map((r) => ({
        rideEventId: r.rideEventId,
        rideApp: r.rideApp,
        amountInr: Number(r.amountInr || 0),
        status: r.status,
        provider: r.provider,
        razorpayPaymentId: r.razorpayPaymentId || null,
        createdAt: r.createdAt,
        paidAt: r.paidAt || r.cashLoggedAt || null
      }));

    return paginateSlice(list, page, limit);
  }
}

function assembleDashboardPayload({
  accountsById,
  driversMap,
  rides,
  cashCollections = [],
  adminAccounts = [],
  tamperAlerts,
  debugDumps,
  parserRules,
  heartbeatTimeoutMinutes = 5,
  filters = {}
}) {
  const todayKey = getLocalDateKey(Date.now());
  const normFilter = normalizePeriodFilter(filters);
  const filterDriverId = filters.driverId || 'ALL';

  const drivers = buildDriverReconciliation(
    { state: { driverAccounts: accountsById, drivers: driversMap, rides } },
    heartbeatTimeoutMinutes,
    normFilter,
    filterDriverId
  );

  const salesSummary = buildSalesSummary(rides, filterDriverId, normFilter);
  const dailyBreakdown = buildDailyRevenue(rides, filterDriverId, normFilter);
  const monthlyBreakdown = buildMonthlyRevenue(rides, filterDriverId, normFilter);
  const yearlyBreakdown = buildYearlyRevenue(rides, filterDriverId, normFilter);

  const allMonthsMap = new Map();
  for (const m of buildMonthlyRevenue(rides, 'ALL', null)) {
    allMonthsMap.set(m.month, { month: m.month, label: m.label });
  }
  const curMonthKey = todayKey.slice(0, 7);
  if (curMonthKey && !allMonthsMap.has(curMonthKey)) {
    const [cy, cm] = curMonthKey.split('-').map(Number);
    const curLabel = new Date(Date.UTC(cy, cm - 1, 1)).toLocaleString('en-US', {
      timeZone: 'UTC', month: 'short', year: 'numeric'
    });
    allMonthsMap.set(curMonthKey, { month: curMonthKey, label: curLabel });
  }
  const availableMonths = Array.from(allMonthsMap.values()).sort((a, b) => b.month.localeCompare(a.month));

  const allYearsSet = new Set(buildYearlyRevenue(rides, 'ALL', null).map((y) => y.year));
  if (todayKey) allYearsSet.add(todayKey.slice(0, 4));
  const availableYears = Array.from(allYearsSet).sort((a, b) => b.localeCompare(a));

  const fullAccountsMap = new Map();
  for (const acc of Object.values(accountsById || {})) {
    fullAccountsMap.set(acc.driverId, {
      driverId: acc.driverId,
      driverName: acc.driverName || acc.driverId,
      vehicleNumber: acc.vehicleNumber || '-',
      phoneNumber: acc.phoneNumber || '',
      createdAt: acc.createdAt || null
    });
  }
  for (const [driverId, info] of Object.entries(driversMap || {})) {
    if (!fullAccountsMap.has(driverId)) {
      fullAccountsMap.set(driverId, {
        driverId,
        driverName: info.driverName || driverId,
        vehicleNumber: info.vehicleNumber || '-',
        phoneNumber: '',
        createdAt: null
      });
    }
  }
  for (const r of rides) {
    if (r.driverId && !fullAccountsMap.has(r.driverId)) {
      fullAccountsMap.set(r.driverId, {
        driverId: r.driverId,
        driverName: r.driverId,
        vehicleNumber: '-',
        phoneNumber: '',
        createdAt: null
      });
    }
  }
  const accounts = Array.from(fullAccountsMap.values()).sort((a, b) =>
    a.driverName.localeCompare(b.driverName, 'en', { sensitivity: 'base' }) ||
    a.driverId.localeCompare(b.driverId, 'en', { sensitivity: 'base' })
  );

  const filteredRides = rides.filter((r) => {
    if (filterDriverId !== 'ALL' && r.driverId !== filterDriverId) return false;
    return matchesPeriodFilter(r, normFilter, todayKey);
  });

  const filteredAlerts = (tamperAlerts || []).filter((a) => {
    if (filterDriverId !== 'ALL' && a.driverId !== filterDriverId) return false;
    if (normFilter.period !== 'ALL' && a.timestamp) {
      return matchesPeriodFilter({ createdAt: a.timestamp }, normFilter, todayKey);
    }
    return true;
  });

  const filteredCashCollections = (cashCollections || []).filter((c) => {
    if (filterDriverId !== 'ALL' && c.driverId !== filterDriverId) return false;
    return matchesPeriodFilter({ createdAt: c.collectedAt || c.collectedDate }, normFilter, todayKey);
  });

  return {
    totalRides: filteredRides.filter((r) => !['UNPARSED_RIDE_END', 'CANCELLED', 'FAILED'].includes(r.status)).length,
    drivers,
    salesSummary,
    dailyBreakdown,
    monthlyBreakdown,
    yearlyBreakdown,
    availableMonths,
    availableYears,
    accounts,
    adminAccounts,
    cashCollections: filteredCashCollections.slice(0, 500),
    parserRules,
    recentRides: filteredRides.slice(0, 500),
    tamperAlerts: filteredAlerts.slice(0, 50),
    debugDumps: (debugDumps || []).slice(0, 20)
  };
}

function decryptRide(ride) {
  if (!ride) return null;
  return {
    ...ride,
    rawSnippet: decryptField(ride.rawSnippet || ''),
    upiString: ride.upiString ? decryptField(ride.upiString) : null,
    razorpayPaymentId: ride.razorpayPaymentId ? decryptField(ride.razorpayPaymentId) : null
  };
}

function mapRideRow(row) {
  if (!row) return null;
  return {
    rideEventId: row.ride_event_id,
    driverId: row.driver_id,
    rideApp: row.ride_app,
    amountInr: Number(row.amount_inr),
    status: row.status,
    detectedByLayers: Array.isArray(row.detected_by_layers) ? row.detected_by_layers : [],
    confidence: row.confidence,
    rawSnippet: decryptField(row.raw_snippet || ''),
    provider: row.provider,
    qrId: row.qr_id,
    qrImageUrl: row.qr_image_url,
    upiString: row.upi_string ? decryptField(row.upi_string) : null,
    expiresAt: row.expires_at ? new Date(row.expires_at).toISOString() : null,
    razorpayPaymentId: row.razorpay_payment_id ? decryptField(row.razorpay_payment_id) : null,
    paidAt: row.paid_at ? new Date(row.paid_at).toISOString() : null,
    cashLoggedAt: row.cash_logged_at ? new Date(row.cash_logged_at).toISOString() : null,
    cashDepositedAt: row.cash_deposited_at ? new Date(row.cash_deposited_at).toISOString() : null,
    cashCollectedByEmail: row.cash_collected_by_email || null,
    cashCollectedByName: row.cash_collected_by_name || null,
    createdAt: new Date(row.created_at).toISOString()
  };
}

class PostgresStore {
  constructor(connectionString) {
    this.pool = new Pool({ connectionString });
    this._initPromise = null;
  }

  async init() {
    if (!this._initPromise) {
      this._initPromise = (async () => {
        const initSql = fs.readFileSync(INIT_SQL_PATH, 'utf8');
        await this.pool.query(initSql);
        await this.pool.query('ALTER TABLE rides ADD COLUMN IF NOT EXISTS cash_deposited_at TIMESTAMPTZ');
        await this.pool.query('ALTER TABLE rides ADD COLUMN IF NOT EXISTS cash_collected_by_email TEXT');
        await this.pool.query('ALTER TABLE rides ADD COLUMN IF NOT EXISTS cash_collected_by_name TEXT');
        await this.pool.query("ALTER TABLE driver_accounts ADD COLUMN IF NOT EXISTS phone_number TEXT NOT NULL DEFAULT ''");
        const admCnt = await this.pool.query('SELECT COUNT(*)::int AS c FROM admin_accounts');
        if ((admCnt.rows[0]?.c || 0) === 0) {
          await this.pool.query(
            `INSERT INTO admin_accounts (email, name, password_hash, is_active)
             VALUES ($1, $2, $3, TRUE), ($4, $5, $6, TRUE)
             ON CONFLICT (email) DO NOTHING`,
            ['info@owngo.in', 'Owngo Admin', hashPin('Admin@123'), 'axiino237@gmail.com', 'Axiino Admin', hashPin('login@123')]
          );
        }
        const existingRules = await this.pool.query('SELECT rules FROM parser_rules WHERE id = 1');
        if (existingRules.rowCount === 0) {
          await this.pool.query(
            'INSERT INTO parser_rules (id, rules) VALUES (1, $1::jsonb) ON CONFLICT (id) DO NOTHING',
            [JSON.stringify(loadDefaultRules())]
          );
        }
      })();
    }
    await this._initPromise;
    return this;
  }

  async close() {
    await this.pool.end();
  }

  async getParserRules() {
    await this.init();
    const res = await this.pool.query('SELECT rules FROM parser_rules WHERE id = 1');
    return res.rows[0]?.rules || loadDefaultRules();
  }

  async saveParserRules(updatedRules) {
    await this.init();
    await this.pool.query(
      `INSERT INTO parser_rules (id, rules, updated_at)
       VALUES (1, $1::jsonb, NOW())
       ON CONFLICT (id) DO UPDATE SET rules = EXCLUDED.rules, updated_at = NOW()`,
      [JSON.stringify(updatedRules)]
    );
  }

  async getAdminAccount(email) {
    await this.init();
    const key = String(email || '').trim().toLowerCase();
    if (!key) return null;
    const res = await this.pool.query('SELECT * FROM admin_accounts WHERE email = $1', [key]);
    const row = res.rows[0];
    if (!row) return null;
    return {
      email: row.email,
      name: row.name,
      passwordHash: row.password_hash,
      isActive: row.is_active !== false,
      createdAt: new Date(row.created_at).toISOString()
    };
  }

  async listAdminAccounts() {
    await this.init();
    const res = await this.pool.query('SELECT email, name, is_active, created_at FROM admin_accounts ORDER BY created_at ASC, email ASC');
    return res.rows.map((row) => ({
      email: row.email,
      name: row.name,
      isActive: row.is_active !== false,
      createdAt: new Date(row.created_at).toISOString()
    }));
  }

  async upsertAdminAccount({ email, originalEmail, name, passwordHash, isActive = true }) {
    await this.init();
    const key = String(email || '').trim().toLowerCase();
    const prevKey = String(originalEmail || '').trim().toLowerCase();
    if (!key) throw new Error('Admin email is required');

    if (prevKey && prevKey !== key) {
      const prevExisting = await this.getAdminAccount(prevKey);
      if (!prevExisting) {
        throw Object.assign(new Error('Original admin account not found'), { statusCode: 404 });
      }
      const conflict = await this.getAdminAccount(key);
      if (conflict) {
        throw Object.assign(new Error(`Admin email ${key} already exists`), { statusCode: 409 });
      }
      const finalName = String(name || prevExisting.name || 'Admin').trim();
      const finalHash = passwordHash || prevExisting.passwordHash;
      const client = await this.pool.connect();
      try {
        await client.query('BEGIN');
        const res = await client.query(
          `UPDATE admin_accounts
           SET email = $2, name = $3, password_hash = $4, is_active = $5
           WHERE email = $1
           RETURNING email, name, is_active, created_at`,
          [prevKey, key, finalName, finalHash, Boolean(isActive)]
        );
        await client.query(
          `UPDATE cash_collections SET collected_by_email = $2, collected_by_name = $3 WHERE LOWER(collected_by_email) = $1`,
          [prevKey, key, finalName]
        );
        await client.query(
          `UPDATE rides SET cash_collected_by_email = $2, cash_collected_by_name = $3 WHERE LOWER(cash_collected_by_email) = $1`,
          [prevKey, key, finalName]
        );
        await client.query('DELETE FROM admin_password_resets WHERE email = $1', [prevKey]);
        await client.query('COMMIT');
        const row = res.rows[0];
        return {
          email: row.email,
          name: row.name,
          isActive: row.is_active !== false,
          createdAt: new Date(row.created_at).toISOString()
        };
      } catch (err) {
        await client.query('ROLLBACK');
        throw err;
      } finally {
        client.release();
      }
    }

    const existing = await this.getAdminAccount(key);
    const finalName = String(name || existing?.name || 'Admin').trim();
    const finalHash = passwordHash || existing?.passwordHash;
    if (!finalHash) throw new Error('Password is required for new admin');
    const res = await this.pool.query(
      `INSERT INTO admin_accounts (email, name, password_hash, is_active)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (email) DO UPDATE SET
         name = EXCLUDED.name,
         password_hash = EXCLUDED.password_hash,
         is_active = EXCLUDED.is_active
       RETURNING email, name, is_active, created_at`,
      [key, finalName, finalHash, Boolean(isActive)]
    );
    const row = res.rows[0];
    return {
      email: row.email,
      name: row.name,
      isActive: row.is_active !== false,
      createdAt: new Date(row.created_at).toISOString()
    };
  }

  async deleteAdminAccount(email) {
    await this.init();
    const key = String(email || '').trim().toLowerCase();
    const cntRes = await this.pool.query('SELECT COUNT(*)::int AS c FROM admin_accounts WHERE is_active = TRUE');
    const activeCount = cntRes.rows[0]?.c || 0;
    const existing = await this.getAdminAccount(key);
    if (!existing) return { deleted: false, reason: 'Admin not found' };
    if (activeCount <= 1 && existing.isActive) {
      return { deleted: false, reason: 'Cannot remove the last active admin' };
    }
    await this.pool.query('DELETE FROM admin_accounts WHERE email = $1', [key]);
    return { deleted: true, email: key };
  }

  async saveAdminPasswordReset({ email, otpHash, expiresAt }) {
    await this.init();
    const key = String(email || '').trim().toLowerCase();
    const res = await this.pool.query(
      `INSERT INTO admin_password_resets (email, otp_hash, attempts, expires_at, created_at)
       VALUES ($1, $2, 0, $3::timestamptz, NOW())
       ON CONFLICT (email) DO UPDATE SET
         otp_hash = EXCLUDED.otp_hash,
         attempts = 0,
         expires_at = EXCLUDED.expires_at,
         created_at = NOW()
       RETURNING *`,
      [key, otpHash, expiresAt]
    );
    const r = res.rows[0];
    return {
      email: r.email,
      otpHash: r.otp_hash,
      attempts: Number(r.attempts || 0),
      expiresAt: new Date(r.expires_at).toISOString(),
      createdAt: new Date(r.created_at).toISOString()
    };
  }

  async getAdminPasswordReset(email) {
    await this.init();
    const key = String(email || '').trim().toLowerCase();
    const res = await this.pool.query('SELECT * FROM admin_password_resets WHERE email = $1', [key]);
    const r = res.rows[0];
    if (!r) return null;
    return {
      email: r.email,
      otpHash: r.otp_hash,
      attempts: Number(r.attempts || 0),
      expiresAt: new Date(r.expires_at).toISOString(),
      createdAt: new Date(r.created_at).toISOString()
    };
  }

  async incrementAdminResetAttempts(email) {
    await this.init();
    const key = String(email || '').trim().toLowerCase();
    const res = await this.pool.query(
      `UPDATE admin_password_resets SET attempts = attempts + 1 WHERE email = $1 RETURNING *`,
      [key]
    );
    const r = res.rows[0];
    if (!r) return null;
    return {
      email: r.email,
      otpHash: r.otp_hash,
      attempts: Number(r.attempts || 0),
      expiresAt: new Date(r.expires_at).toISOString(),
      createdAt: new Date(r.created_at).toISOString()
    };
  }

  async clearAdminPasswordReset(email) {
    await this.init();
    const key = String(email || '').trim().toLowerCase();
    await this.pool.query('DELETE FROM admin_password_resets WHERE email = $1', [key]);
  }

  async getDriverAccount(driverId) {
    await this.init();
    const res = await this.pool.query('SELECT * FROM driver_accounts WHERE driver_id = $1', [driverId]);
    const row = res.rows[0];
    if (!row) return null;
    return {
      driverId: row.driver_id,
      driverName: row.driver_name,
      vehicleNumber: row.vehicle_number,
      phoneNumber: row.phone_number || '',
      pinHash: row.pin_hash,
      createdAt: new Date(row.created_at).toISOString()
    };
  }

  async findDriverAccountByLogin(identifier) {
    await this.init();
    const raw = String(identifier || '').trim();
    if (!raw) return null;
    const direct = await this.getDriverAccount(raw);
    if (direct) return direct;
    const digits = normalizePhoneDigits(raw);
    const res = digits
      ? await this.pool.query(
          `SELECT * FROM driver_accounts
           WHERE phone_number = $1
              OR RIGHT(REGEXP_REPLACE(phone_number, '[^0-9]', '', 'g'), 10) = $2
           LIMIT 1`,
          [raw, digits]
        )
      : await this.pool.query('SELECT * FROM driver_accounts WHERE phone_number = $1 LIMIT 1', [raw]);
    const row = res.rows[0];
    if (!row) return null;
    return {
      driverId: row.driver_id,
      driverName: row.driver_name,
      vehicleNumber: row.vehicle_number,
      phoneNumber: row.phone_number || '',
      pinHash: row.pin_hash,
      createdAt: new Date(row.created_at).toISOString()
    };
  }

  async upsertDriverAccount({ driverId, originalDriverId, driverName, vehicleNumber, phoneNumber, pinHash }) {
    await this.init();
    const targetId = String(driverId || '').trim();
    const prevId = String(originalDriverId || '').trim();
    if (!targetId) throw new Error('driverId is required');

    if (prevId && prevId !== targetId) {
      const prevExisting = await this.getDriverAccount(prevId);
      if (!prevExisting) {
        throw Object.assign(new Error('Original driver account not found'), { statusCode: 404 });
      }
      const conflict = await this.getDriverAccount(targetId);
      if (conflict) {
        throw Object.assign(new Error(`Driver ID ${targetId} already exists`), { statusCode: 409 });
      }
      const finalName = driverName || prevExisting.driverName || targetId;
      const finalVehicle = vehicleNumber || prevExisting.vehicleNumber || '-';
      const finalPhone = phoneNumber !== undefined ? String(phoneNumber || '').trim() : (prevExisting.phoneNumber || '');
      const finalPinHash = pinHash || prevExisting.pinHash || hashPin('1234');

      const client = await this.pool.connect();
      try {
        await client.query('BEGIN');
        const res = await client.query(
          `UPDATE driver_accounts
           SET driver_id = $2, driver_name = $3, vehicle_number = $4, phone_number = $5, pin_hash = $6
           WHERE driver_id = $1
           RETURNING *`,
          [prevId, targetId, finalName, finalVehicle, finalPhone, finalPinHash]
        );
        await client.query(
          `UPDATE drivers SET driver_id = $2, driver_name = $3, vehicle_number = $4 WHERE driver_id = $1`,
          [prevId, targetId, finalName, finalVehicle]
        );
        await client.query(`UPDATE rides SET driver_id = $2 WHERE driver_id = $1`, [prevId, targetId]);
        await client.query(
          `UPDATE cash_collections SET driver_id = $2, driver_name = $3 WHERE driver_id = $1`,
          [prevId, targetId, finalName]
        );
        await client.query(`UPDATE tamper_alerts SET driver_id = $2 WHERE driver_id = $1`, [prevId, targetId]);
        await client.query(`UPDATE debug_dumps SET driver_id = $2 WHERE driver_id = $1`, [prevId, targetId]);
        await client.query('COMMIT');
        const row = res.rows[0];
        return {
          driverId: row.driver_id,
          driverName: row.driver_name,
          vehicleNumber: row.vehicle_number,
          phoneNumber: row.phone_number || '',
          pinHash: row.pin_hash,
          createdAt: new Date(row.created_at).toISOString()
        };
      } catch (err) {
        await client.query('ROLLBACK');
        throw err;
      } finally {
        client.release();
      }
    }

    const existing = await this.getDriverAccount(targetId);
    const finalName = driverName || existing?.driverName || targetId;
    const finalVehicle = vehicleNumber || existing?.vehicleNumber || '-';
    const finalPhone = phoneNumber !== undefined ? String(phoneNumber || '').trim() : (existing?.phoneNumber || '');
    const finalPinHash = pinHash || existing?.pinHash || hashPin('1234');

    const res = await this.pool.query(
      `INSERT INTO driver_accounts (driver_id, driver_name, vehicle_number, phone_number, pin_hash)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (driver_id) DO UPDATE SET
         driver_name = EXCLUDED.driver_name,
         vehicle_number = EXCLUDED.vehicle_number,
         phone_number = EXCLUDED.phone_number,
         pin_hash = EXCLUDED.pin_hash
       RETURNING *`,
      [targetId, finalName, finalVehicle, finalPhone, finalPinHash]
    );
    await this.pool.query(
      `UPDATE drivers SET driver_name = $2, vehicle_number = $3 WHERE driver_id = $1`,
      [targetId, finalName, finalVehicle]
    );
    const row = res.rows[0];
    return {
      driverId: row.driver_id,
      driverName: row.driver_name,
      vehicleNumber: row.vehicle_number,
      phoneNumber: row.phone_number || '',
      pinHash: row.pin_hash,
      createdAt: new Date(row.created_at).toISOString()
    };
  }

  async getDriverSummary(driverId) {
    await this.init();
    const [account, ridesRes] = await Promise.all([
      this.getDriverAccount(driverId),
      this.pool.query(
        `SELECT ride_event_id, driver_id, ride_app, amount_inr, status, provider,
                razorpay_payment_id, paid_at, cash_logged_at, cash_deposited_at, created_at
         FROM rides WHERE driver_id = $1 ORDER BY created_at DESC`,
        [driverId]
      )
    ]);
    return buildDriverTripSummary(driverId, account, ridesRes.rows.map(mapRideRow));
  }

  async findDuplicateRide({ driverId, rideApp, amountInr, dedupWindowSeconds }) {
    await this.init();
    const res = await this.pool.query(
      `SELECT *
       FROM rides
       WHERE driver_id = $1
         AND ride_app = $2
         AND ABS(amount_inr - $3::numeric) <= 0.01
         AND created_at >= NOW() - ($4::int * INTERVAL '1 second')
       ORDER BY created_at DESC
       LIMIT 1`,
      [driverId, rideApp, Number(amountInr), Number(dedupWindowSeconds)]
    );
    return mapRideRow(res.rows[0]);
  }

  async addRideDetectionLayer(rideEventId, detectionLayer) {
    await this.init();
    const existing = await this.getRideById(rideEventId);
    if (!existing) return null;
    if (!existing.detectedByLayers.includes(detectionLayer)) {
      const layers = [...existing.detectedByLayers, detectionLayer];
      const res = await this.pool.query(
        `UPDATE rides
         SET detected_by_layers = $2::jsonb, confidence = 'HIGH_MULTI_LAYER'
         WHERE ride_event_id = $1
         RETURNING *`,
        [rideEventId, JSON.stringify(layers)]
      );
      return mapRideRow(res.rows[0]);
    }
    return existing;
  }

  async insertRide(rideRecord) {
    await this.init();
    const res = await this.pool.query(
      `INSERT INTO rides (
        ride_event_id, driver_id, ride_app, amount_inr, status,
        detected_by_layers, confidence, raw_snippet, provider, qr_id,
        qr_image_url, upi_string, expires_at, razorpay_payment_id, paid_at, cash_logged_at, created_at
      ) VALUES (
        $1, $2, $3, $4, $5,
        $6::jsonb, $7, $8, $9, $10,
        $11, $12, $13, $14, $15, $16, $17
      ) RETURNING *`,
      [
        rideRecord.rideEventId,
        rideRecord.driverId,
        rideRecord.rideApp,
        rideRecord.amountInr,
        rideRecord.status,
        JSON.stringify(rideRecord.detectedByLayers || []),
        rideRecord.confidence,
        encryptField(rideRecord.rawSnippet || ''),
        rideRecord.provider || null,
        rideRecord.qrId || null,
        rideRecord.qrImageUrl || null,
        rideRecord.upiString ? encryptField(rideRecord.upiString) : null,
        rideRecord.expiresAt || null,
        rideRecord.razorpayPaymentId ? encryptField(rideRecord.razorpayPaymentId) : null,
        rideRecord.paidAt || null,
        rideRecord.cashLoggedAt || null,
        rideRecord.createdAt || new Date().toISOString()
      ]
    );
    return mapRideRow(res.rows[0]);
  }

  async getRideById(rideEventId) {
    await this.init();
    const res = await this.pool.query('SELECT * FROM rides WHERE ride_event_id = $1', [rideEventId]);
    return mapRideRow(res.rows[0]);
  }

  async markRidePaid({ rideEventId, qrId, razorpayPaymentId }) {
    await this.init();
    const res = await this.pool.query(
      `UPDATE rides
       SET status = 'PAID',
           razorpay_payment_id = COALESCE($3, razorpay_payment_id),
           paid_at = COALESCE(paid_at, NOW())
       WHERE ($1::text IS NOT NULL AND ride_event_id = $1)
          OR ($2::text IS NOT NULL AND qr_id = $2)
       RETURNING *`,
      [rideEventId || null, qrId || null, razorpayPaymentId ? encryptField(razorpayPaymentId) : null]
    );
    return mapRideRow(res.rows[0]);
  }

  async markRideCash(rideEventId) {
    await this.init();
    const existing = await this.getRideById(rideEventId);
    if (!existing) return null;
    if (existing.status === 'PENDING_PAYMENT') {
      const res = await this.pool.query(
        `UPDATE rides
         SET status = 'CASH_COLLECTED_LOGGED', provider = 'manual_cash', cash_logged_at = NOW()
         WHERE ride_event_id = $1
         RETURNING *`,
        [rideEventId]
      );
      return mapRideRow(res.rows[0]);
    }
    return existing;
  }

  async cancelPendingRide(rideEventId) {
    await this.init();
    const existing = await this.getRideById(rideEventId);
    if (!existing) return null;
    if (existing.status === 'PENDING_PAYMENT') {
      const res = await this.pool.query(
        `UPDATE rides
         SET status = 'CANCELLED'
         WHERE ride_event_id = $1 AND status = 'PENDING_PAYMENT'
         RETURNING *`,
        [rideEventId]
      );
      if (res.rows[0]) return mapRideRow(res.rows[0]);
      return this.getRideById(rideEventId);
    }
    return existing;
  }

  async failPendingRide({ rideEventId, qrId }) {
    await this.init();
    const res = await this.pool.query(
      `UPDATE rides
       SET status = 'FAILED'
       WHERE status = 'PENDING_PAYMENT'
         AND (($1::text IS NOT NULL AND ride_event_id = $1)
           OR ($2::text IS NOT NULL AND qr_id = $2))
       RETURNING *`,
      [rideEventId || null, qrId || null]
    );
    if (res.rows[0]) return mapRideRow(res.rows[0]);
    if (rideEventId) return this.getRideById(rideEventId);
    return null;
  }

  async listPendingRides({ driverId = null, onlyExpiredBeforeIso = null } = {}) {
    await this.init();
    const clauses = ["status = 'PENDING_PAYMENT'"];
    const values = [];
    if (driverId) {
      values.push(driverId);
      clauses.push(`driver_id = $${values.length}`);
    }
    if (onlyExpiredBeforeIso) {
      values.push(onlyExpiredBeforeIso);
      clauses.push(`COALESCE(expires_at, created_at + INTERVAL '5 minutes') <= $${values.length}::timestamptz`);
    }
    const res = await this.pool.query(
      `SELECT * FROM rides WHERE ${clauses.join(' AND ')} ORDER BY created_at DESC LIMIT 500`,
      values
    );
    return res.rows.map(mapRideRow);
  }

  async adminSetRideStatus(rideEventId, status) {
    await this.init();
    const res = await this.pool.query(
      `UPDATE rides
       SET status = $2,
           paid_at = CASE WHEN $2 = 'PAID' AND paid_at IS NULL THEN NOW() ELSE paid_at END,
           cash_logged_at = CASE WHEN $2 = 'CASH_COLLECTED_LOGGED' AND cash_logged_at IS NULL THEN NOW() ELSE cash_logged_at END,
           cash_deposited_at = CASE WHEN $2 = 'CASH_DEPOSITED' AND cash_deposited_at IS NULL THEN NOW() ELSE cash_deposited_at END
       WHERE ride_event_id = $1
       RETURNING *`,
      [rideEventId, status]
    );
    return mapRideRow(res.rows[0]);
  }

  async collectDriverCash(driverId, { collectedByEmail = '', collectedByName = 'Admin' } = {}) {
    await this.init();
    const nowIso = new Date().toISOString();
    const collectedDate = getLocalDateKey(nowIso);
    const res = await this.pool.query(
      `UPDATE rides
       SET status = 'CASH_DEPOSITED',
           cash_deposited_at = $2::timestamptz,
           cash_collected_by_email = $3,
           cash_collected_by_name = $4
       WHERE driver_id = $1 AND status = 'CASH_COLLECTED_LOGGED'
       RETURNING amount_inr`,
      [driverId, nowIso, collectedByEmail, collectedByName]
    );
    const collectedAmount = res.rows.reduce((s, r) => Number((s + Number(r.amount_inr || 0)).toFixed(2)), 0);
    let collectionRecord = null;
    if (res.rowCount > 0) {
      const drv = await this.getDriverAccount(driverId);
      const drvName = drv?.driverName || driverId;
      const colId = `CC_${Date.now()}_${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
      const ins = await this.pool.query(
        `INSERT INTO cash_collections (
          id, driver_id, driver_name, amount_inr, rides_count,
          collected_by_email, collected_by_name, collected_date, collected_at
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::timestamptz)
        RETURNING *`,
        [colId, driverId, drvName, collectedAmount, res.rowCount, collectedByEmail, collectedByName, collectedDate, nowIso]
      );
      const r = ins.rows[0];
      collectionRecord = {
        id: r.id,
        driverId: r.driver_id,
        driverName: r.driver_name,
        amountInr: Number(r.amount_inr),
        ridesCount: Number(r.rides_count),
        collectedByEmail: r.collected_by_email,
        collectedByName: r.collected_by_name,
        collectedDate: r.collected_date,
        collectedAt: new Date(r.collected_at).toISOString()
      };
    }
    return {
      driverId,
      collectedAmount,
      ridesCount: res.rowCount,
      collectedAt: nowIso,
      collectedByEmail,
      collectedByName,
      collection: collectionRecord
    };
  }

  async upsertDriverHeartbeat(driverRecord, tamperAlert = null) {
    await this.init();
    await this.pool.query(
      `INSERT INTO drivers (
        driver_id, driver_name, vehicle_number, accessibility_enabled,
        overlay_enabled, notification_listener_enabled, battery_pct, last_seen_at, updated_at
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, NOW())
      ON CONFLICT (driver_id) DO UPDATE SET
        driver_name = EXCLUDED.driver_name,
        vehicle_number = EXCLUDED.vehicle_number,
        accessibility_enabled = EXCLUDED.accessibility_enabled,
        overlay_enabled = EXCLUDED.overlay_enabled,
        notification_listener_enabled = EXCLUDED.notification_listener_enabled,
        battery_pct = EXCLUDED.battery_pct,
        last_seen_at = EXCLUDED.last_seen_at,
        updated_at = NOW()`,
      [
        driverRecord.driverId,
        driverRecord.driverName,
        driverRecord.vehicleNumber,
        driverRecord.accessibilityEnabled,
        driverRecord.overlayEnabled,
        driverRecord.notificationListenerEnabled,
        driverRecord.batteryPct,
        driverRecord.lastSeenAt
      ]
    );

    if (tamperAlert) {
      await this.pool.query(
        `INSERT INTO tamper_alerts (id, driver_id, reason, created_at)
         VALUES ($1, $2, $3, $4)`,
        [tamperAlert.id, tamperAlert.driverId, tamperAlert.reason, tamperAlert.timestamp]
      );
    }
  }

  async insertDebugDump(dumpRecord) {
    await this.init();
    await this.pool.query(
      `INSERT INTO debug_dumps (id, driver_id, package_name, extracted_text, created_at)
       VALUES ($1, $2, $3, $4, $5)`,
      [
        dumpRecord.id,
        dumpRecord.driverId,
        dumpRecord.packageName,
        dumpRecord.extractedText,
        dumpRecord.timestamp
      ]
    );
  }

  async getDashboardData(heartbeatTimeoutMinutes = 5, filters = {}) {
    await this.init();
    const [accountsRes, adminsList, driversRes, ridesRes, collectionsRes, alertsRes, dumpsRes, rules] = await Promise.all([
      this.pool.query('SELECT driver_id, driver_name, vehicle_number, phone_number, created_at FROM driver_accounts ORDER BY driver_name ASC, created_at DESC'),
      this.listAdminAccounts(),
      this.pool.query('SELECT * FROM drivers'),
      this.pool.query(
        `SELECT ride_event_id, driver_id, ride_app, amount_inr, status, confidence, provider, qr_id,
                razorpay_payment_id, paid_at, cash_logged_at, cash_deposited_at,
                cash_collected_by_email, cash_collected_by_name, created_at
         FROM rides ORDER BY created_at DESC LIMIT 10000`
      ),
      filters.lite
        ? Promise.resolve({ rows: [] })
        : this.pool.query('SELECT * FROM cash_collections ORDER BY collected_at DESC LIMIT 200'),
      this.pool.query('SELECT * FROM tamper_alerts ORDER BY created_at DESC LIMIT 100'),
      this.pool.query('SELECT * FROM debug_dumps ORDER BY created_at DESC LIMIT 20'),
      this.getParserRules()
    ]);

    const accountsMap = {};
    for (const row of accountsRes.rows) {
      accountsMap[row.driver_id] = {
        driverId: row.driver_id,
        driverName: row.driver_name,
        vehicleNumber: row.vehicle_number,
        phoneNumber: row.phone_number || '',
        createdAt: new Date(row.created_at).toISOString()
      };
    }

    const driversMap = {};
    for (const row of driversRes.rows) {
      driversMap[row.driver_id] = {
        driverId: row.driver_id,
        driverName: row.driver_name,
        vehicleNumber: row.vehicle_number,
        accessibilityEnabled: row.accessibility_enabled,
        overlayEnabled: row.overlay_enabled,
        notificationListenerEnabled: row.notification_listener_enabled,
        batteryPct: row.battery_pct,
        lastSeenAt: row.last_seen_at ? new Date(row.last_seen_at).toISOString() : null
      };
    }

    const cashCollections = collectionsRes.rows.map((r) => ({
      id: r.id,
      driverId: r.driver_id,
      driverName: r.driver_name,
      amountInr: Number(r.amount_inr),
      ridesCount: Number(r.rides_count),
      collectedByEmail: r.collected_by_email,
      collectedByName: r.collected_by_name,
      collectedDate: r.collected_date,
      collectedAt: new Date(r.collected_at).toISOString()
    }));

    return assembleDashboardPayload({
      accountsById: accountsMap,
      driversMap,
      rides: ridesRes.rows.map(mapRideRow),
      cashCollections,
      adminAccounts: adminsList,
      tamperAlerts: alertsRes.rows.map((row) => ({
        id: row.id,
        driverId: row.driver_id,
        reason: row.reason,
        timestamp: new Date(row.created_at).toISOString()
      })),
      debugDumps: dumpsRes.rows.map((row) => ({
        id: row.id,
        driverId: row.driver_id,
        packageName: row.package_name,
        extractedText: row.extracted_text,
        timestamp: new Date(row.created_at).toISOString()
      })),
      parserRules: rules,
      heartbeatTimeoutMinutes,
      filters
    });
  }

  async getAdminRidesPage({ period = 'ALL', date = '', month = 'ALL', year = 'ALL', from = '', to = '', driverId = 'ALL', status = 'ALL', q = '', page = 1, limit = 25 } = {}) {
    await this.init();
    const tz = process.env.APP_TIMEZONE || 'Asia/Kolkata';
    const normPeriod = normalizePeriodFilter({ period, date, month, year, from, to });
    const params = [];
    let clauses = [];
    if (normPeriod.period !== 'ALL') {
      params.push(tz);
      const dateExpr = `TO_CHAR(COALESCE(r.paid_at, r.cash_logged_at, r.created_at) AT TIME ZONE $${params.length}, 'YYYY-MM-DD')`;
      const built = buildSqlPeriodFilter(normPeriod, dateExpr, params, tz);
      clauses = built.clauses;
    }
    clauses.push(`r.status <> 'UNPARSED_RIDE_END'`);

    const drvF = String(driverId || 'ALL').trim();
    if (drvF !== 'ALL') {
      params.push(drvF);
      clauses.push(`r.driver_id = $${params.length}`);
    }
    const statusF = String(status || 'ALL').trim().toUpperCase();
    if (statusF !== 'ALL') {
      params.push(statusF);
      clauses.push(`r.status = $${params.length}`);
    }

    const search = String(q || '').trim().toLowerCase();
    const whereSql = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
    const safeLimit = Math.min(100, Math.max(1, Number(limit) || 25));
    const safePage = Math.max(1, Number(page) || 1);

    if (!search) {
      const countRes = await this.pool.query(
        `SELECT COUNT(*)::int AS total FROM rides r ${whereSql}`,
        params
      );
      const total = countRes.rows[0]?.total || 0;
      const totalPages = Math.max(1, Math.ceil(total / safeLimit));
      const clampedPage = Math.min(safePage, totalPages);
      const offset = (clampedPage - 1) * safeLimit;
      const pageParams = [...params, safeLimit, offset];
      const rowsRes = await this.pool.query(
        `SELECT r.ride_event_id, r.driver_id, COALESCE(da.driver_name, r.driver_id) AS driver_name,
                r.ride_app, r.amount_inr, r.status, r.confidence, r.provider, r.qr_id,
                r.razorpay_payment_id, r.paid_at, r.cash_logged_at, r.cash_deposited_at, r.created_at
         FROM rides r
         LEFT JOIN driver_accounts da ON da.driver_id = r.driver_id
         ${whereSql}
         ORDER BY r.created_at DESC
         LIMIT $${pageParams.length - 1} OFFSET $${pageParams.length}`,
        pageParams
      );
      const items = rowsRes.rows.map((row) => ({
        ...mapRideRow(row),
        driverName: row.driver_name || row.driver_id
      }));
      return { items, total, page: clampedPage, limit: safeLimit, totalPages, hasMore: clampedPage < totalPages };
    }

    // With search text (also supports encrypted razorpay_payment_id), filter period/driver/status in SQL first, then match
    const candRes = await this.pool.query(
      `SELECT r.ride_event_id, r.driver_id, COALESCE(da.driver_name, r.driver_id) AS driver_name,
              r.ride_app, r.amount_inr, r.status, r.confidence, r.provider, r.qr_id,
              r.razorpay_payment_id, r.paid_at, r.cash_logged_at, r.cash_deposited_at, r.created_at
       FROM rides r
       LEFT JOIN driver_accounts da ON da.driver_id = r.driver_id
       ${whereSql}
       ORDER BY r.created_at DESC
       LIMIT 2500`,
      params
    );
    const matched = candRes.rows
      .map((row) => ({ ...mapRideRow(row), driverName: row.driver_name || row.driver_id }))
      .filter((r) => {
        const hay = `${r.rideEventId} ${r.driverId} ${r.driverName} ${r.razorpayPaymentId || ''} ${r.provider || ''} ${r.amountInr} ${r.status}`.toLowerCase();
        return hay.includes(search);
      });
    return paginateSlice(matched, safePage, safeLimit);
  }

  async getAdminCollectionsPage({ period = 'ALL', date = '', month = 'ALL', year = 'ALL', from = '', to = '', driverId = 'ALL', q = '', page = 1, limit = 25 } = {}) {
    await this.init();
    const tz = process.env.APP_TIMEZONE || 'Asia/Kolkata';
    const params = [];
    const { clauses } = buildSqlPeriodFilter({ period, date, month, year, from, to }, 'collected_date', params, tz);

    const drvF = String(driverId || 'ALL').trim();
    if (drvF !== 'ALL') {
      params.push(drvF);
      clauses.push(`driver_id = $${params.length}`);
    }
    const search = String(q || '').trim();
    if (search) {
      params.push(`%${search}%`);
      const pIdx = `$${params.length}`;
      clauses.push(`(driver_id ILIKE ${pIdx} OR driver_name ILIKE ${pIdx} OR collected_by_name ILIKE ${pIdx} OR collected_by_email ILIKE ${pIdx} OR collected_date ILIKE ${pIdx} OR CAST(amount_inr AS TEXT) ILIKE ${pIdx})`);
    }
    const whereSql = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
    const safeLimit = Math.min(100, Math.max(1, Number(limit) || 25));
    const safePage = Math.max(1, Number(page) || 1);

    const countRes = await this.pool.query(
      `SELECT COUNT(*)::int AS total FROM cash_collections ${whereSql}`,
      params
    );
    const total = countRes.rows[0]?.total || 0;
    const totalPages = Math.max(1, Math.ceil(total / safeLimit));
    const clampedPage = Math.min(safePage, totalPages);
    const offset = (clampedPage - 1) * safeLimit;
    const pageParams = [...params, safeLimit, offset];
    const rowsRes = await this.pool.query(
      `SELECT * FROM cash_collections ${whereSql} ORDER BY collected_at DESC LIMIT $${pageParams.length - 1} OFFSET $${pageParams.length}`,
      pageParams
    );
    const items = rowsRes.rows.map((r) => ({
      id: r.id,
      driverId: r.driver_id,
      driverName: r.driver_name,
      amountInr: Number(r.amount_inr),
      ridesCount: Number(r.rides_count),
      collectedByEmail: r.collected_by_email,
      collectedByName: r.collected_by_name,
      collectedDate: r.collected_date,
      collectedAt: new Date(r.collected_at).toISOString()
    }));
    return { items, total, page: clampedPage, limit: safeLimit, totalPages, hasMore: clampedPage < totalPages };
  }

  async getDriverTripsPage({ driverId, mode = 'ALL', q = '', page = 1, limit = 20 } = {}) {
    await this.init();
    const params = [driverId];
    const m = String(mode || 'ALL').trim().toUpperCase();
    const clauses = ['driver_id = $1'];
    if (m === 'UPI') {
      clauses.push(`status = 'PAID'`);
    } else if (m === 'CASH') {
      clauses.push(`status IN ('CASH_COLLECTED_LOGGED', 'CASH_DEPOSITED')`);
    } else {
      clauses.push(`status IN ('PAID', 'CASH_COLLECTED_LOGGED', 'CASH_DEPOSITED')`);
    }
    const whereSql = `WHERE ${clauses.join(' AND ')}`;
    const search = String(q || '').trim().toLowerCase();
    const safeLimit = Math.min(100, Math.max(1, Number(limit) || 20));
    const safePage = Math.max(1, Number(page) || 1);

    if (!search) {
      const countRes = await this.pool.query(`SELECT COUNT(*)::int AS total FROM rides ${whereSql}`, params);
      const total = countRes.rows[0]?.total || 0;
      const totalPages = Math.max(1, Math.ceil(total / safeLimit));
      const clampedPage = Math.min(safePage, totalPages);
      const offset = (clampedPage - 1) * safeLimit;
      const rowsRes = await this.pool.query(
        `SELECT ride_event_id, driver_id, ride_app, amount_inr, status, provider,
                razorpay_payment_id, paid_at, cash_logged_at, created_at
         FROM rides ${whereSql}
         ORDER BY created_at DESC
         LIMIT $2 OFFSET $3`,
        [driverId, safeLimit, offset]
      );
      const items = rowsRes.rows.map((row) => {
        const mapped = mapRideRow(row);
        return {
          rideEventId: mapped.rideEventId,
          rideApp: mapped.rideApp,
          amountInr: mapped.amountInr,
          status: mapped.status,
          provider: mapped.provider,
          razorpayPaymentId: mapped.razorpayPaymentId,
          createdAt: mapped.createdAt,
          paidAt: mapped.paidAt || mapped.cashLoggedAt || null
        };
      });
      return { items, total, page: clampedPage, limit: safeLimit, totalPages, hasMore: clampedPage < totalPages };
    }

    const candRes = await this.pool.query(
      `SELECT ride_event_id, driver_id, ride_app, amount_inr, status, provider,
              razorpay_payment_id, paid_at, cash_logged_at, created_at
       FROM rides ${whereSql}
       ORDER BY created_at DESC
       LIMIT 1000`,
      params
    );
    const matched = candRes.rows
      .map(mapRideRow)
      .filter((r) => {
        const hay = `${r.rideEventId} ${r.rideApp || ''} ${r.razorpayPaymentId || ''} ${r.amountInr} ${r.status}`.toLowerCase();
        return hay.includes(search);
      })
      .map((r) => ({
        rideEventId: r.rideEventId,
        rideApp: r.rideApp,
        amountInr: r.amountInr,
        status: r.status,
        provider: r.provider,
        razorpayPaymentId: r.razorpayPaymentId,
        createdAt: r.createdAt,
        paidAt: r.paidAt || r.cashLoggedAt || null
      }));
    return paginateSlice(matched, safePage, safeLimit);
  }
}

function createStore(options = {}) {
  if (options.storePath) {
    return new JsonStore(options.storePath);
  }
  const databaseUrl = options.databaseUrl || process.env.DATABASE_URL;
  if (databaseUrl) {
    return new PostgresStore(databaseUrl);
  }
  return new JsonStore();
}

module.exports = { JsonStore, PostgresStore, createStore };
