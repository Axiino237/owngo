function findDuplicateRide(rides, { driverId, rideApp, amountInr, dedupWindowSeconds }) {
  const now = Date.now();
  const windowMs = dedupWindowSeconds * 1000;
  const targetAmount = Number(amountInr);

  return rides.find((r) => {
    if (r.driverId !== driverId) return false;
    if (r.rideApp !== rideApp) return false;
    if (Math.abs(Number(r.amountInr) - targetAmount) > 0.01) return false;
    const createdMs = new Date(r.createdAt).getTime();
    return now - createdMs <= windowMs;
  });
}

function getLocalDateKey(isoOrDate) {
  const d = new Date(isoOrDate);
  if (Number.isNaN(d.getTime())) return '';
  const tz = process.env.APP_TIMEZONE || 'Asia/Kolkata';
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: tz,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).format(d);
}

function getRideDateKey(ride) {
  return getLocalDateKey(ride.paidAt || ride.cashLoggedAt || ride.createdAt) || getLocalDateKey(ride.createdAt);
}

function normalizePeriodFilter(filterSpecOrMonth = null) {
  if (!filterSpecOrMonth || filterSpecOrMonth === 'ALL') {
    return { period: 'ALL', date: '', month: 'ALL', year: 'ALL', from: '', to: '' };
  }
  if (typeof filterSpecOrMonth === 'string') {
    return { period: 'MONTH', date: '', month: filterSpecOrMonth, year: filterSpecOrMonth.slice(0, 4), from: '', to: '' };
  }
  const periodRaw = String(filterSpecOrMonth.period || '').toUpperCase();
  const date = String(filterSpecOrMonth.date || '').trim();
  const month = String(filterSpecOrMonth.month || 'ALL').trim() || 'ALL';
  const year = String(filterSpecOrMonth.year || 'ALL').trim() || 'ALL';
  const from = String(filterSpecOrMonth.from || '').trim();
  const to = String(filterSpecOrMonth.to || '').trim();

  let period = periodRaw || 'ALL';
  if (!periodRaw) {
    if (date) period = 'DATE';
    else if (month !== 'ALL') period = 'MONTH';
    else if (year !== 'ALL') period = 'YEAR';
    else if (from || to) period = 'RANGE';
  }
  return { period, date, month, year, from, to };
}

function matchesPeriodFilter(ride, filterSpec = null, todayKey = getLocalDateKey(Date.now())) {
  const f = normalizePeriodFilter(filterSpec);
  const dateKey = getRideDateKey(ride);
  if (!dateKey) return f.period === 'ALL';

  switch (f.period) {
    case 'TODAY':
      return dateKey === todayKey;
    case 'DATE':
      return f.date ? dateKey === f.date : true;
    case 'MONTH':
      return f.month && f.month !== 'ALL' ? dateKey.slice(0, 7) === f.month : true;
    case 'YEAR':
      return f.year && f.year !== 'ALL' ? dateKey.slice(0, 4) === f.year : true;
    case 'RANGE':
      return (!f.from || dateKey >= f.from) && (!f.to || dateKey <= f.to);
    case 'ALL':
    default:
      return true;
  }
}

function createEmptyDriverSummary(driverId, info = null) {
  const now = Date.now();
  const lastSeenMs = info?.lastSeenAt ? new Date(info.lastSeenAt).getTime() : 0;
  const missingPerms = [];
  if (info) {
    if (!info.accessibilityEnabled) missingPerms.push('Accessibility');
    if (!info.overlayEnabled) missingPerms.push('Overlay');
    if (!info.notificationListenerEnabled) missingPerms.push('NotificationListener');
  }

  return {
    driverId,
    driverName: info?.driverName || driverId,
    vehicleNumber: info?.vehicleNumber || '-',
    lastSeenAt: info?.lastSeenAt || null,
    isOffline: !lastSeenMs,
    missingPerms,
    tamperRisk: Boolean(info && missingPerms.length > 0),
    todayTripCount: 0,
    todayUpiPaidInr: 0,
    todayCashInr: 0,
    todayCashDepositedInr: 0,
    todayEarningsInr: 0,
    totalRidesDetected: 0,
    totalDetectedFareInr: 0,
    totalUpiPaidInr: 0,
    totalCashMarkedInr: 0,
    cashInHandInr: 0,
    totalCashDepositedInr: 0,
    totalCollectedInr: 0,
    totalEarningsInr: 0,
    unpaidPendingInr: 0,
    unpaidCount: 0,
    failedInr: 0,
    failedCount: 0,
    cancelledInr: 0,
    cancelledCount: 0,
    unparsedEventsCount: 0
  };
}

function buildDriverReconciliation(store, heartbeatTimeoutMinutes = 5, filterSpecOrMonth = null, filterDriverId = null) {
  const now = Date.now();
  const todayKey = getLocalDateKey(now);
  const normFilter = normalizePeriodFilter(filterSpecOrMonth);
  const timeoutMs = heartbeatTimeoutMinutes * 60 * 1000;
  const summaryByDriver = {};

  const accounts = store.state.driverAccounts || {};
  for (const [driverId, acc] of Object.entries(accounts)) {
    if (filterDriverId && filterDriverId !== 'ALL' && driverId !== filterDriverId) continue;
    summaryByDriver[driverId] = createEmptyDriverSummary(driverId, {
      driverName: acc.driverName,
      vehicleNumber: acc.vehicleNumber,
      lastSeenAt: null,
      accessibilityEnabled: true,
      overlayEnabled: true,
      notificationListenerEnabled: true
    });
    summaryByDriver[driverId].isOffline = true;
    summaryByDriver[driverId].tamperRisk = false;
  }

  for (const [driverId, info] of Object.entries(store.state.drivers || {})) {
    if (filterDriverId && filterDriverId !== 'ALL' && driverId !== filterDriverId) continue;
    const lastSeenMs = info.lastSeenAt ? new Date(info.lastSeenAt).getTime() : 0;
    const isOffline = !lastSeenMs || (now - lastSeenMs > timeoutMs);
    const summary = createEmptyDriverSummary(driverId, info);
    summary.isOffline = isOffline;
    summary.tamperRisk = summary.missingPerms.length > 0 || isOffline;
    summaryByDriver[driverId] = summary;
  }

  for (const ride of store.state.rides || []) {
    if (filterDriverId && filterDriverId !== 'ALL' && ride.driverId !== filterDriverId) continue;
    if (!matchesPeriodFilter(ride, normFilter, todayKey)) continue;

    if (!summaryByDriver[ride.driverId]) {
      summaryByDriver[ride.driverId] = createEmptyDriverSummary(ride.driverId, null);
    }

    const d = summaryByDriver[ride.driverId];
    const amt = Number(ride.amountInr || 0);
    if (ride.status === 'CANCELLED') {
      d.cancelledInr = Number((d.cancelledInr + amt).toFixed(2));
      d.cancelledCount += 1;
      continue;
    }
    if (ride.status === 'FAILED') {
      d.failedInr = Number((d.failedInr + amt).toFixed(2));
      d.failedCount += 1;
      continue;
    }
    if (ride.status === 'UNPARSED_RIDE_END') {
      d.unparsedEventsCount += 1;
      continue;
    }
    const rideDateKey = getRideDateKey(ride);
    const isToday = rideDateKey === todayKey || getLocalDateKey(ride.createdAt) === todayKey;

    d.totalRidesDetected += 1;
    d.totalDetectedFareInr = Number((d.totalDetectedFareInr + amt).toFixed(2));

    if (ride.status === 'PAID') {
      d.totalUpiPaidInr = Number((d.totalUpiPaidInr + amt).toFixed(2));
      d.totalCollectedInr = Number((d.totalCollectedInr + amt).toFixed(2));
      d.totalEarningsInr = Number((d.totalEarningsInr + amt).toFixed(2));
      if (isToday) {
        d.todayTripCount += 1;
        d.todayUpiPaidInr = Number((d.todayUpiPaidInr + amt).toFixed(2));
        d.todayEarningsInr = Number((d.todayEarningsInr + amt).toFixed(2));
      }
    } else if (ride.status === 'CASH_COLLECTED_LOGGED') {
      d.totalCashMarkedInr = Number((d.totalCashMarkedInr + amt).toFixed(2));
      d.cashInHandInr = Number((d.cashInHandInr + amt).toFixed(2));
      d.totalEarningsInr = Number((d.totalEarningsInr + amt).toFixed(2));
      if (isToday) {
        d.todayTripCount += 1;
        d.todayCashInr = Number((d.todayCashInr + amt).toFixed(2));
        d.todayEarningsInr = Number((d.todayEarningsInr + amt).toFixed(2));
      }
    } else if (ride.status === 'CASH_DEPOSITED') {
      d.totalCashDepositedInr = Number((d.totalCashDepositedInr + amt).toFixed(2));
      d.totalCollectedInr = Number((d.totalCollectedInr + amt).toFixed(2));
      d.totalEarningsInr = Number((d.totalEarningsInr + amt).toFixed(2));
      if (isToday) {
        d.todayTripCount += 1;
        d.todayCashDepositedInr = Number((d.todayCashDepositedInr + amt).toFixed(2));
        d.todayEarningsInr = Number((d.todayEarningsInr + amt).toFixed(2));
      }
    } else {
      d.unpaidPendingInr = Number((d.unpaidPendingInr + amt).toFixed(2));
      d.unpaidCount += 1;
    }
  }

  return Object.values(summaryByDriver).map((d) => ({
    ...d,
    mismatchFlag: d.unpaidCount > 0 || d.unparsedEventsCount > 0 || d.tamperRisk
  }));
}

function createEmptyBucket(extra = {}) {
  return {
    tripCount: 0,
    upiInr: 0,
    cashInHandInr: 0,
    cashDepositedInr: 0,
    collectedInr: 0,
    revenueInr: 0,
    ...extra
  };
}

function accumulateRideIntoBucket(bucket, ride) {
  const amt = Number(ride.amountInr || 0);
  if (ride.status === 'PAID') {
    bucket.tripCount += 1;
    bucket.upiInr = Number((bucket.upiInr + amt).toFixed(2));
    bucket.collectedInr = Number((bucket.collectedInr + amt).toFixed(2));
    bucket.revenueInr = Number((bucket.revenueInr + amt).toFixed(2));
  } else if (ride.status === 'CASH_COLLECTED_LOGGED') {
    bucket.tripCount += 1;
    bucket.cashInHandInr = Number((bucket.cashInHandInr + amt).toFixed(2));
    bucket.revenueInr = Number((bucket.revenueInr + amt).toFixed(2));
  } else if (ride.status === 'CASH_DEPOSITED') {
    bucket.tripCount += 1;
    bucket.cashDepositedInr = Number((bucket.cashDepositedInr + amt).toFixed(2));
    bucket.collectedInr = Number((bucket.collectedInr + amt).toFixed(2));
    bucket.revenueInr = Number((bucket.revenueInr + amt).toFixed(2));
  }
}

function formatDayLabel(dateKey) {
  const [y, m, d] = dateKey.split('-').map(Number);
  if (!y || !m || !d) return dateKey;
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString('en-GB', {
    timeZone: 'UTC',
    day: '2-digit',
    month: 'short',
    year: 'numeric'
  });
}

function formatMonthLabel(monthKey) {
  const [y, m] = monthKey.split('-').map(Number);
  if (!y || !m) return monthKey;
  return new Date(Date.UTC(y, m - 1, 1)).toLocaleString('en-US', {
    timeZone: 'UTC',
    month: 'short',
    year: 'numeric'
  });
}

function buildTimeframeBreakdown(rides, filterDriverId = null, filterSpec = null, granularity = 'month') {
  const todayKey = getLocalDateKey(Date.now());
  const normFilter = filterSpec ? normalizePeriodFilter(filterSpec) : null;
  const byKey = {};

  for (const ride of rides || []) {
    if (ride.status === 'UNPARSED_RIDE_END' || ride.status === 'CANCELLED' || ride.status === 'FAILED') continue;
    if (filterDriverId && filterDriverId !== 'ALL' && ride.driverId !== filterDriverId) continue;
    if (normFilter && !matchesPeriodFilter(ride, normFilter, todayKey)) continue;

    const dateKey = getRideDateKey(ride);
    if (!dateKey) continue;

    let key = dateKey.slice(0, 7);
    if (granularity === 'day') key = dateKey;
    else if (granularity === 'year') key = dateKey.slice(0, 4);

    if (!byKey[key]) {
      let label = key;
      if (granularity === 'day') label = formatDayLabel(key);
      else if (granularity === 'month') label = formatMonthLabel(key);
      const baseFields = granularity === 'day'
        ? { date: key, label }
        : granularity === 'year'
          ? { year: key, label }
          : { month: key, label };
      byKey[key] = createEmptyBucket(baseFields);
    }

    accumulateRideIntoBucket(byKey[key], ride);
  }

  return Object.entries(byKey)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([, v]) => v);
}

function buildMonthlyRevenue(rides, filterDriverId = null, filterSpec = null) {
  return buildTimeframeBreakdown(rides, filterDriverId, filterSpec, 'month');
}

function buildYearlyRevenue(rides, filterDriverId = null, filterSpec = null) {
  return buildTimeframeBreakdown(rides, filterDriverId, filterSpec, 'year');
}

function buildDailyRevenue(rides, filterDriverId = null, filterSpec = null) {
  return buildTimeframeBreakdown(rides, filterDriverId, filterSpec, 'day');
}

function buildSalesSummary(rides, filterDriverId = null, filterSpec = null) {
  const todayKey = getLocalDateKey(Date.now());
  const normFilter = normalizePeriodFilter(filterSpec);

  const dayKey = (normFilter.period === 'DATE' && normFilter.date) ? normFilter.date : todayKey;
  const monthKey = (normFilter.period === 'MONTH' && normFilter.month && normFilter.month !== 'ALL')
    ? normFilter.month
    : (normFilter.period === 'DATE' && normFilter.date ? normFilter.date.slice(0, 7) : todayKey.slice(0, 7));
  const yearKey = (normFilter.period === 'YEAR' && normFilter.year && normFilter.year !== 'ALL')
    ? normFilter.year
    : (monthKey ? monthKey.slice(0, 4) : todayKey.slice(0, 4));

  const dayBucket = createEmptyBucket({ key: dayKey, label: formatDayLabel(dayKey), isToday: dayKey === todayKey });
  const monthBucket = createEmptyBucket({ key: monthKey, label: formatMonthLabel(monthKey) });
  const yearBucket = createEmptyBucket({ key: yearKey, label: yearKey });

  for (const ride of rides || []) {
    if (ride.status === 'UNPARSED_RIDE_END' || ride.status === 'CANCELLED' || ride.status === 'FAILED') continue;
    if (filterDriverId && filterDriverId !== 'ALL' && ride.driverId !== filterDriverId) continue;

    const rideDate = getRideDateKey(ride);
    if (!rideDate) continue;

    if (rideDate === dayKey) accumulateRideIntoBucket(dayBucket, ride);
    if (rideDate.slice(0, 7) === monthKey) accumulateRideIntoBucket(monthBucket, ride);
    if (rideDate.slice(0, 4) === yearKey) accumulateRideIntoBucket(yearBucket, ride);
  }

  return { day: dayBucket, month: monthBucket, year: yearBucket };
}

module.exports = {
  findDuplicateRide,
  buildDriverReconciliation,
  buildMonthlyRevenue,
  buildYearlyRevenue,
  buildDailyRevenue,
  buildSalesSummary,
  normalizePeriodFilter,
  matchesPeriodFilter,
  getLocalDateKey,
  getRideDateKey
};
