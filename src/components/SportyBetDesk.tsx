import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Calendar,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Copy,
  ExternalLink,
  ShieldCheck,
  XCircle,
} from 'lucide-react';
import type {
  AnalyzedPrediction,
  BackgroundJobRecord,
  DeskScorecardResponse,
  MeasuredLiftResponse,
  ModelValidationRegistryRow,
  SportyBetApprovalStatus,
  SportyBetDeskResponse,
  SportyBetHistoryResponse,
  Stage4RiskProfile,
  Stage4TargetTier,
  Stage4Ticket,
} from '../types/prediction';
import {
  formatBannerDisplayDate,
  formatEv,
  formatIsoTimestamp,
  formatOdds,
  formatPercent,
  formatTicketStatusIndicator,
  getConfidenceStyle,
  getTicketStatusColorClass,
  normalizeCodeOutcomeStatus,
} from '../utils/formatters';
import {
  buildAdminHeaders,
  getStoredAdminPasscode,
  setStoredAdminPasscode,
} from '../utils/adminAuth';
import { Stage4TicketsPanel } from './Stage4TicketsPanel';
import {
  classifyCandidateForBulkApproval,
  formatRiskProfileLabel,
  getTicketKickoffStatus,
  selectApprovedBetSlipTickets,
  selectAutoBuiltDeskBetSlips,
  summarizeApprovableCandidates,
} from '../utils/stage4BetSlips';

interface SportyBetDeskProps {
  lagosDateKey: string;
  isPipelineRunning?: boolean;
  onRefreshParent?: () => Promise<void>;
}

const STAGE4_RISK_TABS: Array<{ id: Stage4RiskProfile; label: string; floor: string }> = [
  { id: 'LOW_RISK', label: 'Low Risk', floor: 'pCons ≥ 65% · ≤ 2 supp · E[ret] ≥ 86/100' },
  { id: 'MODERATE_RISK', label: 'Moderate Risk', floor: 'pCons ≥ 46% (~50%+) · ≤ 3 supp · E[ret] ≥ 80/100' },
  { id: 'CALCULATED_RISK', label: 'Calculated Risk', floor: 'No market-based legs · Value only' },
];

const STAGE4_TIER_LABELS: Record<Stage4TargetTier, string> = {
  TWO_ODDS: '2 Odds Target (1.75x – 2.60x)',
  THREE_TO_SEVEN_ODDS: '3–7 Odds Target (3.00x – 7.00x)',
  TEN_ODDS: '10 Odds Target (8.50x – 13.00x)',
  MAX_REASONABLE: 'Max Reasonable Accumulator',
};

const DAILY_SLIP_ORDER: string[] = [
  'DAILY_BEST_SELECTION',
  'DAILY_TWO_ODDS',
  'DAILY_THREE_TO_FIVE_ODDS',
  'DAILY_TEN_ODDS',
  'DAILY_MAXIMUM_ODDS',
  'DAILY_HUNDRED_ODDS',
  'DAILY_JACKPOT',
];

const DAILY_BIG_ODDS_TIERS = new Set<string>(['DAILY_HUNDRED_ODDS', 'DAILY_JACKPOT']);

const DAILY_SLIP_LABELS: Record<string, string> = {
  DAILY_BEST_SELECTION: 'Best Selection',
  DAILY_TWO_ODDS: '2 Odds',
  DAILY_THREE_TO_FIVE_ODDS: '3–5 Odds',
  DAILY_TEN_ODDS: '10 Odds',
  DAILY_MAXIMUM_ODDS: 'Maximum Odds',
  DAILY_HUNDRED_ODDS: '100 Odds',
  DAILY_JACKPOT: '₦100 Jackpot',
};

const DAILY_SLIP_TABS: Array<{ id: string; label: string }> = [
  { id: 'ALL', label: 'All Slips' },
  { id: 'DAILY_BEST_SELECTION', label: 'Best Selection' },
  { id: 'DAILY_TWO_ODDS', label: '2 Odds' },
  { id: 'DAILY_THREE_TO_FIVE_ODDS', label: '3–5 Odds' },
  { id: 'DAILY_TEN_ODDS', label: '10 Odds' },
  { id: 'DAILY_MAXIMUM_ODDS', label: 'Maximum Odds' },
  { id: 'DAILY_HUNDRED_ODDS', label: '100 Odds' },
  { id: 'DAILY_JACKPOT', label: '₦100 Jackpot' },
];

function formatNgnPayout(odds: number, stake = 100): string {
  const payout = odds * stake;
  if (!Number.isFinite(payout) || payout <= 0) return '₦0';
  if (payout >= 1_000_000) return `₦${(payout / 1_000_000).toFixed(2)}M`;
  return `₦${Math.round(payout).toLocaleString('en-NG')}`;
}

function formatSlipHitProb(p: number): string {
  if (!Number.isFinite(p) || p <= 0) return '0.0%';
  if (p >= 0.01) return `${(p * 100).toFixed(1)}%`;
  if (p >= 0.0001) return `${(p * 100).toFixed(3)}%`;
  return `${(p * 100).toFixed(4)}%`;
}

export function SportyBetDesk({
  lagosDateKey,
  isPipelineRunning = false,
  onRefreshParent,
}: SportyBetDeskProps) {
  const [selectedDate, setSelectedDate] = useState<string>(lagosDateKey || 'today');
  const [availableDates, setAvailableDates] = useState<string[]>([]);
  const [deskData, setDeskData] = useState<SportyBetDeskResponse | null>(null);
  const [scorecard, setScorecard] = useState<DeskScorecardResponse | null>(null);
  const [measuredLift, setMeasuredLift] = useState<MeasuredLiftResponse | null>(null);
  const [marketBlends, setMarketBlends] = useState<Array<{
    sport: string;
    marketFamily: string;
    selectionSide: string;
    lineBucket: string;
    sampleSize: number;
    marketOnlyBrier: number | null;
    modelOnlyBrier: number | null;
    walkForwardBlendBrier: number | null;
    skillBlendVsMarket: number | null;
    activeWeight: number;
    useBlend: boolean;
    deViggedBaselineAvailable: boolean;
  }>>([]);
  const [dailyPredictions, setDailyPredictions] = useState<AnalyzedPrediction[]>([]);
  const [historyData, setHistoryData] = useState<SportyBetHistoryResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [activeDeskJob, setActiveDeskJob] = useState<BackgroundJobRecord | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [historyFeedback, setHistoryFeedback] = useState<{
    tone: 'ok' | 'warn';
    text: string;
  } | null>(null);
  const [needsPasscode, setNeedsPasscode] = useState(false);
  const [passcodeInput, setPasscodeInput] = useState(() => getStoredAdminPasscode());
  const [showUnavailable, setShowUnavailable] = useState(false);
  const [validationRows, setValidationRows] = useState<ModelValidationRegistryRow[]>([]);
  const [showValidationDrawer, setShowValidationDrawer] = useState(false);
  const [showBlockedReadiness, setShowBlockedReadiness] = useState(false);
  const [showAdvancedTools, setShowAdvancedTools] = useState(false);
  const [selectedRiskProfile, setSelectedRiskProfile] = useState<Stage4RiskProfile>('LOW_RISK');
  const [expandedTicketIds, setExpandedTicketIds] = useState<Record<string, boolean>>({});
  const [copiedTicketId, setCopiedTicketId] = useState<string | null>(null);
  const [dailySlipTab, setDailySlipTab] = useState<string>('ALL');
  const [queueFeedback, setQueueFeedback] = useState<{
    tone: 'ok' | 'warn' | 'error';
    text: string;
    needsPasscode?: boolean;
  } | null>(null);
  const [ticketFeedbackById, setTicketFeedbackById] = useState<
    Record<string, { tone: 'ok' | 'warn' | 'error'; text: string; needsPasscode?: boolean }>
  >({});

  useEffect(() => {
    if (lagosDateKey && selectedDate === '') {
      setSelectedDate(lagosDateKey);
    }
  }, [lagosDateKey, selectedDate]);

  const loadArchiveList = useCallback(async () => {
    try {
      const r = await fetch('/api/archive');
      if (r.ok) {
        const d = (await r.json()) as { dates?: Array<{ dateKey: string }> };
        setAvailableDates((d.dates ?? []).map((x) => x.dateKey));
      }
    } catch {
      // ignore
    }
  }, []);

  const fetchHistory = useCallback(async () => {
    try {
      const r = await fetch('/api/sportybet/history');
      if (r.ok) {
        const d = (await r.json()) as SportyBetHistoryResponse;
        setHistoryData(d);
      }
    } catch {
      // ignore
    }
  }, []);

  const fetchDesk = useCallback(
    async (dateKeyToLoad: string) => {
      setLoading(true);
      try {
        const target = dateKeyToLoad || 'today';
        const results = await Promise.allSettled([
          fetch(`/api/sportybet/desk/${target}`),
          fetch(`/api/daily/${target}?includeRaw=0`),
          fetch('/api/models/validation-registry'),
          fetch('/api/sportybet/scorecard'),
          fetch('/api/diagnostics/measured-lift'),
          fetch('/api/models/market-blends'),
        ]);
        const [deskR, dailyR, valR, scoreR, liftR, blendR] = results;
        const safeJson = async <T,>(
          settled: PromiseSettledResult<Response>
        ): Promise<T | null> => {
          if (settled.status !== 'fulfilled' || !settled.value.ok) return null;
          try {
            return (await settled.value.json()) as T;
          } catch {
            return null;
          }
        };

        const [deskDataRes, dailyDataRes, valDataRes, scoreDataRes, liftDataRes, blendDataRes] =
          await Promise.all([
            safeJson<SportyBetDeskResponse>(deskR),
            safeJson<{ predictions?: AnalyzedPrediction[] }>(dailyR),
            safeJson<{ rows?: ModelValidationRegistryRow[] }>(valR),
            safeJson<DeskScorecardResponse>(scoreR),
            safeJson<MeasuredLiftResponse>(liftR),
            safeJson<{ rows?: typeof marketBlends }>(blendR),
          ]);

        if (deskDataRes) setDeskData(deskDataRes);
        if (dailyDataRes) setDailyPredictions(dailyDataRes.predictions ?? []);
        if (valDataRes) setValidationRows(valDataRes.rows ?? []);
        if (scoreDataRes) setScorecard(scoreDataRes);
        if (liftDataRes) setMeasuredLift(liftDataRes);
        if (blendDataRes) setMarketBlends(blendDataRes.rows ?? []);
        await fetchHistory();
      } catch {
        setFeedback('Could not load the latest SportyBet Desk data right now. Please try again.');
      } finally {
        setLoading(false);
      }
    },
    [fetchHistory]
  );

  const pollJobUntilDone = useCallback(
    async (jobId: string, fallbackDateKey: string) => {
      for (let attempt = 0; attempt < 90; attempt++) {
        await new Promise((r) => setTimeout(r, 4000));
        if (document.hidden) continue;
        try {
          const res = await fetch(`/api/jobs/${jobId}`);
          if (!res.ok) continue;
          const payload = (await res.json()) as { job?: BackgroundJobRecord };
          const job = payload.job;
          if (!job) continue;
          setActiveDeskJob(job);
          if (job.status === 'SUCCEEDED' || job.status === 'FAILED' || job.status === 'CANCELLED') {
            setActiveDeskJob(null);
            setFeedback(
              job.status === 'SUCCEEDED'
                ? job.resultSummary || 'SportyBet operation completed.'
                : job.errorMessage || 'SportyBet background job failed.'
            );
            await fetchDesk(fallbackDateKey);
            if (onRefreshParent) await onRefreshParent();
            return;
          }
        } catch {
          // keep polling
        }
      }
      setActiveDeskJob(null);
    },
    [fetchDesk, onRefreshParent]
  );

  const prevPipelineRunning = useRef(isPipelineRunning);

  useEffect(() => {
    void loadArchiveList();
  }, [loadArchiveList]);

  useEffect(() => {
    void fetchDesk(selectedDate || 'today');
  }, [fetchDesk, selectedDate]);

  // Refresh automatically when a background startup/manual pipeline transitions from running -> finished
  useEffect(() => {
    if (prevPipelineRunning.current && !isPipelineRunning) {
      void fetchDesk(selectedDate || 'today');
      void loadArchiveList();
    }
    prevPipelineRunning.current = isPipelineRunning;
  }, [isPipelineRunning, fetchDesk, loadArchiveList, selectedDate]);

  const effectiveDate = deskData?.dateKey || lagosDateKey;

  useEffect(() => {
    setQueueFeedback(null);
    setTicketFeedbackById({});
  }, [effectiveDate]);

  const predById = useMemo(() => {
    const map = new Map<string, AnalyzedPrediction>();
    for (const p of dailyPredictions) {
      map.set(p.id, p);
    }
    return map;
  }, [dailyPredictions]);

  const verifiedCandidates = useMemo(
    () =>
      (deskData?.verifications ?? []).filter(
        (v) => v.availabilityStatus === 'VERIFIED' || v.availabilityStatus === 'ODDS_CHANGED'
      ),
    [deskData?.verifications]
  );

  const approvalsMap = deskData?.approvals ?? {};
  const approvedCount =
    deskData?.summary.approvedCount ??
    verifiedCandidates.filter((v) => approvalsMap[v.predictionId]?.approvalStatus === 'APPROVED').length;

  const handleVerifyCandidates = async (overridePasscode?: string) => {
    setBusyAction('verify-candidates');
    setFeedback(null);
    try {
      const res = await fetch('/api/sportybet/verify-candidates', {
        method: 'POST',
        headers: buildAdminHeaders(overridePasscode),
        body: JSON.stringify({ dateKey: effectiveDate }),
      });
      const data = await res.json();
      if (res.status === 401) {
        setNeedsPasscode(true);
        setFeedback(data.error || 'Admin passcode required.');
      } else if (!res.ok) {
        setNeedsPasscode(false);
        setFeedback(data.message || data.error || 'Candidate verification could not start.');
      } else {
        setNeedsPasscode(false);
        setFeedback(data.message || 'Candidate verification queued.');
        if (data.queued && data.job?.id) {
          setActiveDeskJob(data.job);
          await pollJobUntilDone(data.job.id, effectiveDate);
        } else {
          await fetchDesk(effectiveDate);
        }
      }
    } catch {
      setFeedback('Network error while starting candidate verification. Please try again.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleSetApproval = async (
    items: Array<{ predictionId: string; approvalStatus: SportyBetApprovalStatus }>,
    emptyHint?: string,
    overridePasscode?: string
  ) => {
    if (items.length === 0) {
      const msg =
        emptyHint ||
        'No eligible positive-EV picks can be approved right now for this date.';
      setFeedback(msg);
      setQueueFeedback({ tone: 'warn', text: msg });
      return;
    }
    setBusyAction('approvals');
    setFeedback(null);
    setQueueFeedback(null);
    try {
      const res = await fetch('/api/sportybet/approvals', {
        method: 'POST',
        headers: buildAdminHeaders(overridePasscode),
        body: JSON.stringify({ dateKey: effectiveDate, items }),
      });
      const data = await res.json();
      if (res.status === 401) {
        const msg =
          data.error ||
          'Admin passcode required to update selection approvals. Enter it below and try again.';
        setNeedsPasscode(true);
        setFeedback(msg);
        setQueueFeedback({ tone: 'warn', text: msg, needsPasscode: true });
      } else if (!res.ok) {
        const msg = data.error || data.message || 'Could not update approval.';
        setNeedsPasscode(false);
        setFeedback(msg);
        setQueueFeedback({ tone: 'error', text: msg });
      } else {
        const msg = data.message || 'Approval updated.';
        setNeedsPasscode(false);
        setFeedback(msg);
        setQueueFeedback({ tone: 'ok', text: msg });
        await fetchDesk(effectiveDate);
      }
    } catch {
      const msg = 'Network error while updating approval.';
      setFeedback(msg);
      setQueueFeedback({ tone: 'error', text: msg });
    } finally {
      setBusyAction(null);
    }
  };

  const handleVerifyAllHistoryCodes = async () => {
    setBusyAction('verify-history-codes');
    setFeedback(null);
    setHistoryFeedback(null);
    try {
      const res = await fetch('/api/sportybet/history/verify', {
        method: 'POST',
        headers: buildAdminHeaders(),
        body: JSON.stringify({ triggerResultsCheck: true }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.status === 401) {
        const msg =
          data.error ||
          'Admin passcode required to verify all booking codes. Enter the passcode at the top of SportyBet Desk.';
        setNeedsPasscode(true);
        setFeedback(msg);
        setHistoryFeedback({ tone: 'warn', text: msg });
      } else if (!res.ok) {
        const msg = data.error || data.message || 'Could not verify booking codes.';
        setNeedsPasscode(false);
        setFeedback(msg);
        setHistoryFeedback({ tone: 'warn', text: msg });
      } else {
        const msg = data.message || 'Verified all SportyBet booking codes.';
        setNeedsPasscode(false);
        if (data.history) {
          setHistoryData(data.history as SportyBetHistoryResponse);
        }
        setFeedback(msg);
        setHistoryFeedback({ tone: 'ok', text: msg });
        await fetchDesk(effectiveDate);
      }
    } catch {
      const msg = 'Could not reach the server to check Won / Lost right now. Please try again.';
      setFeedback(msg);
      setHistoryFeedback({ tone: 'warn', text: msg });
    } finally {
      setBusyAction(null);
    }
  };

  const handleEvaluateStage4 = async () => {
    setBusyAction('stage4-evaluate');
    setFeedback(null);
    try {
      const res = await fetch('/api/sportybet/evaluate', {
        method: 'POST',
        headers: buildAdminHeaders(),
        body: JSON.stringify({ dateKey: effectiveDate }),
      });
      const data = await res.json();
      if (res.status === 401) setNeedsPasscode(true);
      else setNeedsPasscode(false);
      setFeedback(data.message || data.error || 'Candidate evaluation complete.');
      await fetchDesk(effectiveDate);
    } catch {
      setFeedback('Network error while evaluating candidates. Please try again.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleBuildDailySlips = async () => {
    setBusyAction('daily-slips-build');
    setFeedback(null);
    try {
      const res = await fetch('/api/sportybet/build-daily-slips', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ dateKey: effectiveDate }),
      });
      const data = await res.json();
      setFeedback(data.message || data.error || 'Daily bet slips generated.');
      await fetchDesk(effectiveDate);
    } catch {
      setFeedback('Could not generate daily bet slips right now.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleBuildStage4Tickets = async () => {
    setBusyAction('stage4-build');
    setFeedback(null);
    try {
      const res = await fetch('/api/sportybet/build', {
        method: 'POST',
        headers: buildAdminHeaders(),
        body: JSON.stringify({ dateKey: effectiveDate }),
      });
      const data = await res.json();
      if (res.status === 401) setNeedsPasscode(true);
      else setNeedsPasscode(false);
      setFeedback(data.message || data.error || 'Multi-sport tickets built.');
      await fetchDesk(effectiveDate);
    } catch {
      setFeedback('Network error while building multi-sport tickets. Please try again.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleApproveStage4Ticket = async (
    ticketId: string,
    approvalStatus: SportyBetApprovalStatus,
    overridePasscode?: string
  ) => {
    setBusyAction(`s4-approve-${ticketId}`);
    setFeedback(null);
    setTicketFeedbackById((prev) => {
      const next = { ...prev };
      delete next[ticketId];
      return next;
    });
    try {
      const res = await fetch('/api/sportybet/approve-ticket', {
        method: 'POST',
        headers: buildAdminHeaders(overridePasscode),
        body: JSON.stringify({ ticketId, approvalStatus }),
      });
      const data = await res.json();
      if (res.status === 401) {
        const msg =
          data.error ||
          'Admin passcode required to approve this ticket. Enter it below and try again.';
        setNeedsPasscode(true);
        setFeedback(msg);
        setTicketFeedbackById((prev) => ({
          ...prev,
          [ticketId]: { tone: 'warn', text: msg, needsPasscode: true },
        }));
      } else if (!res.ok) {
        const msg = data.message || data.error || 'Ticket could not be approved.';
        setNeedsPasscode(false);
        setFeedback(msg);
        setTicketFeedbackById((prev) => ({
          ...prev,
          [ticketId]: { tone: 'error', text: msg },
        }));
      } else {
        const msg =
          approvalStatus === 'APPROVED'
            ? 'Ticket approved — now listed in Bet Slips (Approved Tickets) below.'
            : data.message || `Ticket moved back to ${approvalStatus}.`;
        setNeedsPasscode(false);
        setFeedback(msg);
        setTicketFeedbackById((prev) => ({
          ...prev,
          [ticketId]: { tone: 'ok', text: msg },
        }));
        await fetchDesk(effectiveDate);
      }
    } catch {
      const msg = 'Network error while updating ticket approval.';
      setFeedback(msg);
      setTicketFeedbackById((prev) => ({
        ...prev,
        [ticketId]: { tone: 'error', text: msg },
      }));
    } finally {
      setBusyAction(null);
    }
  };

  const handleGenerateStage4Code = async (ticketId: string, overridePasscode?: string) => {
    setBusyAction(`s4-code-${ticketId}`);
    setFeedback(null);
    setTicketFeedbackById((prev) => {
      const next = { ...prev };
      delete next[ticketId];
      return next;
    });
    try {
      const res = await fetch('/api/sportybet/generate-code', {
        method: 'POST',
        headers: buildAdminHeaders(overridePasscode),
        body: JSON.stringify({ ticketId }),
      });
      const data = await res.json();
      if (res.status === 401) {
        const msg =
          data.error ||
          'Admin passcode required to generate booking code. Enter it below and try again.';
        setNeedsPasscode(true);
        setFeedback(msg);
        setTicketFeedbackById((prev) => ({
          ...prev,
          [ticketId]: { tone: 'warn', text: msg, needsPasscode: true },
        }));
      } else if (!res.ok) {
        const msg = data.message || data.error || 'Could not generate booking code.';
        setNeedsPasscode(false);
        setFeedback(msg);
        setTicketFeedbackById((prev) => ({
          ...prev,
          [ticketId]: { tone: 'error', text: msg },
        }));
      } else {
        const msg = data.message || 'Booking code verified.';
        setNeedsPasscode(false);
        setFeedback(msg);
        setTicketFeedbackById((prev) => ({
          ...prev,
          [ticketId]: { tone: 'ok', text: msg },
        }));
        await fetchDesk(effectiveDate);
      }
    } catch {
      const msg = 'Network error while generating booking code.';
      setFeedback(msg);
      setTicketFeedbackById((prev) => ({
        ...prev,
        [ticketId]: { tone: 'error', text: msg },
      }));
    } finally {
      setBusyAction(null);
    }
  };

  const evalByPredId = useMemo(() => {
    const m = new Map<string, NonNullable<SportyBetDeskResponse['candidateEvaluations']>[number]>();
    for (const ev of deskData?.candidateEvaluations ?? []) {
      m.set(ev.predictionId, ev);
    }
    return m;
  }, [deskData?.candidateEvaluations]);

  const boundApprovalsMap = deskData?.boundApprovals ?? {};
  const stage4Tickets = deskData?.stage4Tickets ?? [];
  const matrixTickets: Stage4Ticket[] = stage4Tickets.filter(
    (t) => !String(t.targetTier).startsWith('DAILY_') && !t.id.startsWith('daily_')
  );
  const profileTickets: Stage4Ticket[] = matrixTickets.filter(
    (t) => t.riskProfile === selectedRiskProfile
  );
  const dedicatedDailySlips = useMemo(() => {
    return stage4Tickets
      .filter((t) => String(t.targetTier).startsWith('DAILY_') || t.id.startsWith('daily_'))
      .sort(
        (a, b) =>
          DAILY_SLIP_ORDER.indexOf(String(a.targetTier)) -
          DAILY_SLIP_ORDER.indexOf(String(b.targetTier))
      );
  }, [stage4Tickets]);
  const fallbackAutoBuiltSlips = useMemo(
    () => selectAutoBuiltDeskBetSlips(matrixTickets, 'ALL'),
    [matrixTickets]
  );
  const usingDedicatedDailySlips = dedicatedDailySlips.length > 0;
  const activeDailySlips = useMemo(() => {
    const base = usingDedicatedDailySlips
      ? dedicatedDailySlips
      : fallbackAutoBuiltSlips.map((i) => i.ticket);
    if (dailySlipTab === 'ALL') return base;
    return base.filter((t) => String(t.targetTier) === dailySlipTab);
  }, [usingDedicatedDailySlips, dedicatedDailySlips, fallbackAutoBuiltSlips, dailySlipTab]);

  const maxGameReuse = useMemo(() => {
    const counts = new Map<string, number>();
    const list = usingDedicatedDailySlips
      ? dedicatedDailySlips
      : fallbackAutoBuiltSlips.map((i) => i.ticket);
    for (const t of list) {
      if (t.legs.length === 0) continue;
      // 100 Odds & ₦100 Jackpot run on their own distinct-match big-odds lane
      if (DAILY_BIG_ODDS_TIERS.has(String(t.targetTier))) continue;
      const seenInTicket = new Set<string>();
      for (const l of t.legs) {
        const key = l.sportybetEventId || l.fixture.toLowerCase();
        if (seenInTicket.has(key)) continue;
        seenInTicket.add(key);
        counts.set(key, (counts.get(key) ?? 0) + 1);
      }
    }
    return counts.size > 0 ? Math.max(...counts.values()) : 0;
  }, [usingDedicatedDailySlips, dedicatedDailySlips, fallbackAutoBuiltSlips]);

  const readyDailySlipCount = (usingDedicatedDailySlips ? dedicatedDailySlips : fallbackAutoBuiltSlips.map((i) => i.ticket)).filter(
    (t) => t.legs.length > 0
  ).length;
  const standbyDailySlipCount = usingDedicatedDailySlips
    ? dedicatedDailySlips.filter((t) => t.status === 'UNAVAILABLE' && t.legs.length === 0).length
    : 0;
  const queueSummary = useMemo(
    () =>
      summarizeApprovableCandidates({
        verifiedCandidates,
        predById,
        evalByPredId,
        getApprovalStatus: (predictionId) =>
          boundApprovalsMap[predictionId]?.approvalStatus ??
          approvalsMap[predictionId]?.approvalStatus ??
          'PENDING',
        dateKey: effectiveDate,
      }),
    [verifiedCandidates, predById, evalByPredId, boundApprovalsMap, approvalsMap, effectiveDate]
  );

  return (
    <div className="space-y-6">
      {/* SportyBet Desk Masthead */}
      <section className="rounded-xl border border-slate-200 bg-white p-6 dark:border-slate-800 dark:bg-slate-900">
        <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
          <div>
            <p className="text-xs font-semibold tracking-wider text-emerald-700 dark:text-emerald-400">
              BETPULSE SPORTYBET BETTING DESK · NIGERIA LIVE VERIFICATION
            </p>
            <h1 className="mt-1 font-display text-2xl font-bold tracking-tight text-slate-900 dark:text-white">
              SPORTYBET DESK — {formatBannerDisplayDate(deskData?.displayDate || 'TODAY')}
            </h1>
            <p className="mt-1 text-sm text-slate-600 dark:text-slate-400 max-w-2xl">
              Automatically built daily from verified, low-margin SportyBet Nigeria matches across cashout slips (<strong>Best Selection</strong>, <strong>2 Odds</strong>, <strong>3–5 Odds</strong>, <strong>10 Odds</strong>, <strong>Maximum Odds</strong> — capped at <strong>max 2 slips</strong> per match). <strong>100 Odds</strong> and <strong>₦100 Jackpot</strong> only release when enough high-probability, low-margin matches exist to protect win/loss ratio.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            {availableDates.length > 0 && (
              <label className="inline-flex items-center gap-1.5 text-xs text-slate-700 dark:text-slate-300">
                <Calendar className="h-3.5 w-3.5 text-slate-500" aria-hidden="true" />
                <select
                  aria-label="Select SportyBet Desk edition date"
                  value={effectiveDate}
                  onChange={(e) => setSelectedDate(e.target.value)}
                  className="rounded-lg border border-slate-200 bg-white px-2.5 py-2 font-mono text-xs text-slate-900 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
                >
                  {Array.from(new Set([lagosDateKey, ...availableDates].filter(Boolean))).map((d) => (
                    <option key={d} value={d}>
                      {d}
                    </option>
                  ))}
                </select>
              </label>
            )}

            <button
              type="button"
              data-testid="generate-daily-slips-btn"
              disabled={busyAction !== null || verifiedCandidates.length === 0}
              onClick={() => void handleBuildDailySlips()}
              className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-700 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-800 disabled:opacity-50 whitespace-nowrap shrink-0 cursor-pointer"
            >
              <span>
                {busyAction === 'daily-slips-build' ? 'Generating...' : 'Generate Daily Slips'}
              </span>
            </button>

            <button
              type="button"
              data-testid="header-verify-codes-btn"
              disabled={busyAction !== null}
              onClick={() => void handleVerifyAllHistoryCodes()}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-xs font-medium text-slate-800 hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100 dark:hover:bg-slate-700 whitespace-nowrap shrink-0 cursor-pointer"
            >
              <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{busyAction === 'verify-history-codes' ? 'Checking...' : 'Check Won / Lost'}</span>
            </button>
          </div>
        </div>

        {/* Clean 4-Stat Summary Strip */}
        <div className="mt-6 pt-5 border-t border-slate-100 dark:border-slate-800 grid grid-cols-2 sm:grid-cols-4 gap-4">
          <div>
            <div className="text-xs text-slate-500 dark:text-slate-400">Daily Bet Slips</div>
            <div className="mt-0.5 font-mono text-lg font-semibold tabular-nums text-emerald-700 dark:text-emerald-400">
              {readyDailySlipCount}
              {usingDedicatedDailySlips && (
                <span className="ml-1.5 font-sans text-[11px] font-normal text-slate-500 dark:text-slate-400">
                  / {dedicatedDailySlips.length}
                </span>
              )}
            </div>
          </div>
          <div>
            <div className="text-xs text-slate-500 dark:text-slate-400">Verified Matches</div>
            <div className="mt-0.5 font-mono text-lg font-semibold tabular-nums">
              {deskData?.summary.verifiedCount ?? 0}
            </div>
          </div>
          <div>
            <div className="text-xs text-slate-500 dark:text-slate-400">Cashout Game Reuse</div>
            <div className="mt-0.5 font-mono text-lg font-semibold tabular-nums text-sky-700 dark:text-sky-400">
              {maxGameReuse}
              <span className="ml-1.5 font-sans text-[11px] font-normal text-slate-500 dark:text-slate-400">
                / 2 max
              </span>
            </div>
          </div>
          <div>
            <div className="text-xs text-slate-500 dark:text-slate-400">Code Record (W / L / P)</div>
            <div className="mt-0.5 font-mono text-lg font-semibold tabular-nums">
              <span className="text-emerald-700 dark:text-emerald-400">{historyData?.totals.won ?? 0}</span>
              <span className="mx-1 text-slate-300 dark:text-slate-600">/</span>
              <span className="text-rose-700 dark:text-rose-400">{historyData?.totals.lost ?? 0}</span>
              <span className="mx-1 text-slate-300 dark:text-slate-600">/</span>
              <span className="text-amber-700 dark:text-amber-300">{historyData?.totals.pending ?? 0}</span>
            </div>
          </div>
        </div>

        {activeDeskJob && (
          <div className="mt-4 rounded-lg border border-emerald-200 bg-emerald-50/70 px-4 py-2.5 text-xs text-emerald-950 dark:border-emerald-800 dark:bg-emerald-950/30 dark:text-emerald-100">
            <div className="flex items-center justify-between gap-2">
              <span className="font-semibold">
                {activeDeskJob.jobType}: {activeDeskJob.currentStage}
              </span>
              <span className="font-mono tabular-nums">{activeDeskJob.progressPercent}%</span>
            </div>
            {activeDeskJob.checkpoint?.message && (
              <p className="mt-0.5 text-emerald-800 dark:text-emerald-300">{activeDeskJob.checkpoint.message}</p>
            )}
          </div>
        )}

        {feedback && (
          <div className="mt-4 rounded-lg border border-slate-200 bg-slate-50 px-4 py-2.5 text-xs text-slate-800 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
            <span>{feedback}</span>
            {needsPasscode && (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  const cleaned = passcodeInput.trim();
                  if (!cleaned) return;
                  setStoredAdminPasscode(cleaned);
                  setNeedsPasscode(false);
                  setFeedback('Admin passcode saved for this session. You can now retry your action.');
                }}
                className="flex items-center gap-2 shrink-0"
              >
                <input
                  type="password"
                  value={passcodeInput}
                  onChange={(e) => setPasscodeInput(e.target.value)}
                  placeholder="Enter admin passcode"
                  aria-label="Admin passcode"
                  className="rounded-md border border-slate-300 bg-white px-2.5 py-1 text-xs text-slate-900 dark:border-slate-600 dark:bg-slate-900 dark:text-white"
                />
                <button
                  type="submit"
                  className="rounded-md bg-slate-900 px-2.5 py-1 text-xs font-semibold text-white dark:bg-emerald-700 cursor-pointer"
                >
                  Save Passcode
                </button>
              </form>
            )}
          </div>
        )}

        {/* Validation registry moved inside Advanced Tools drawer below */}
      </section>

      {/* SECTION 1: Daily Auto-Generated Bet Slips */}
      <section
        id="approved-bet-slips"
        data-testid="approved-bet-slips-section"
        className="rounded-xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900 overflow-hidden"
      >
        <div className="border-b border-slate-200 px-5 py-4 dark:border-slate-800 flex flex-col gap-3">
          <div>
            <h2 className="text-base font-semibold text-slate-900 dark:text-white">
              Daily Bet Slips ({readyDailySlipCount}
              {standbyDailySlipCount > 0 ? ` · ${standbyDailySlipCount} standby` : ''})
            </h2>
            <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
              Cashout slips cap every match at <strong>2 slips max</strong> and exclude high-vig markets. Big-odds tickets (<strong>100 Odds</strong> &amp; <strong>₦100 Jackpot</strong>) stay on <strong>Standby</strong> whenever the day&apos;s slate isn&apos;t strong enough.
            </p>
          </div>
          {usingDedicatedDailySlips && (
            <div className="flex flex-wrap items-center gap-1 rounded-lg border border-slate-200 bg-slate-50 p-1 dark:border-slate-700 dark:bg-slate-800/60 w-fit max-w-full">
              {DAILY_SLIP_TABS.map((tab) => {
                const count =
                  tab.id === 'ALL'
                    ? dedicatedDailySlips.filter((t) => t.legs.length > 0).length
                    : dedicatedDailySlips.filter((t) => String(t.targetTier) === tab.id && t.legs.length > 0).length;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    data-testid={`daily-slip-tab-${tab.id}`}
                    onClick={() => setDailySlipTab(tab.id)}
                    className={`rounded-md px-2.5 py-1 text-xs font-medium whitespace-nowrap shrink-0 cursor-pointer transition-colors ${
                      dailySlipTab === tab.id
                        ? 'bg-slate-900 text-white dark:bg-emerald-700'
                        : 'text-slate-600 hover:bg-white dark:text-slate-300 dark:hover:bg-slate-700'
                    }`}
                  >
                    {tab.label} ({count})
                  </button>
                );
              })}
            </div>
          )}
        </div>

        <div className="p-5 space-y-4">
          {loading ? (
            <div className="h-32 animate-pulse rounded-xl border border-slate-200 bg-slate-50 dark:border-slate-800 dark:bg-slate-800/40" />
          ) : activeDailySlips.length === 0 ? (
            <div
              data-testid="approved-bet-slips-empty"
              className="rounded-lg border border-dashed border-slate-300 bg-slate-50/70 px-6 py-8 text-center dark:border-slate-700 dark:bg-slate-800/30"
            >
              <h3 className="text-sm font-semibold text-slate-900 dark:text-white">
                No Bet Slips Generated for {deskData?.displayDate || effectiveDate}
              </h3>
              <p className="mt-1.5 text-xs text-slate-600 dark:text-slate-400 max-w-xl mx-auto">
                Click <strong>Generate Daily Slips</strong> above to automatically build cashout slips plus <strong>100 Odds</strong> and <strong>₦100 Jackpot</strong> tickets with live SportyBet booking codes.
              </p>
            </div>
          ) : (
            <div className="space-y-4">
              {activeDailySlips.map((t) => {
                const slipFeedback = ticketFeedbackById[t.id];
                const title =
                  DAILY_SLIP_LABELS[String(t.targetTier)] ??
                  STAGE4_TIER_LABELS[t.targetTier] ??
                  String(t.targetTier);
                const openUrl =
                  t.shareUrl && (t.bookingCodeStatus === 'VERIFIED' || t.bookingCodeStatus === 'GENERATED')
                    ? t.shareUrl
                    : 'https://www.sportybet.com/ng/';
                const resultBadge = normalizeCodeOutcomeStatus(t.settlementStatus);
                const tierKeyStr = String(t.targetTier);
                const isBigOddsCard = DAILY_BIG_ODDS_TIERS.has(tierKeyStr);
                const isJackpotCard = tierKeyStr === 'DAILY_JACKPOT';
                const hitProbVal = t.hitProbability ?? t.pJoint;
                return (
                  <article
                    key={t.id}
                    data-testid={`daily-bet-slip-${t.targetTier}`}
                    className={`rounded-xl border bg-white dark:bg-slate-900 overflow-hidden ${
                      t.status === 'UNAVAILABLE'
                        ? 'border-slate-200 dark:border-slate-800 opacity-85'
                        : isJackpotCard
                          ? 'border-amber-300 dark:border-amber-800/70'
                          : 'border-emerald-200/80 dark:border-emerald-900/60'
                    }`}
                  >
                    <div className="px-5 py-3.5 border-b border-slate-100 dark:border-slate-800 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                      <div>
                        <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
                          <span
                            className={`font-semibold ${
                              isBigOddsCard
                                ? 'text-amber-700 dark:text-amber-400'
                                : 'text-sky-700 dark:text-sky-400'
                            }`}
                          >
                            {isJackpotCard
                              ? '₦100 JACKPOT · HIGH VARIANCE'
                              : isBigOddsCard
                                ? 'BIG ODDS LADDER'
                                : 'AUTO-GENERATED'}
                          </span>
                          <span aria-hidden="true">·</span>
                          <span
                            className={`font-semibold ${
                              t.status === 'READY'
                                ? 'text-emerald-700 dark:text-emerald-400'
                                : t.status === 'SHORTFALL'
                                  ? 'text-amber-700 dark:text-amber-400'
                                  : isBigOddsCard
                                    ? 'text-slate-600 dark:text-slate-300'
                                    : 'text-slate-500'
                            }`}
                          >
                            {t.status === 'UNAVAILABLE' && isBigOddsCard ? 'STANDBY' : t.status}
                          </span>
                          {t.legs.length > 0 && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span className={`font-semibold ${getTicketStatusColorClass(resultBadge)}`}>
                                {formatTicketStatusIndicator(resultBadge)}
                              </span>
                            </>
                          )}
                        </div>
                        <h3 className="mt-0.5 font-display text-base font-bold text-slate-900 dark:text-white">
                          {title} — {formatBannerDisplayDate(deskData?.displayDate || effectiveDate)}
                        </h3>
                        {t.shortfallReason && (
                          <p
                            className={`mt-0.5 text-[11px] ${
                              t.status === 'UNAVAILABLE'
                                ? 'text-slate-600 dark:text-slate-400'
                                : 'text-amber-700 dark:text-amber-300'
                            }`}
                          >
                            {t.shortfallReason}
                          </p>
                        )}
                      </div>
                      {t.legs.length === 0 && t.status === 'UNAVAILABLE' && (
                        <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400 shrink-0">
                          No booking code minted
                        </div>
                      )}
                      {t.legs.length > 0 && (
                        <div className="flex flex-wrap items-center gap-4 text-right font-mono tabular-nums">
                          <div>
                            <div className="text-[11px] font-sans text-slate-500 dark:text-slate-400">Legs</div>
                            <div className="text-sm font-semibold text-slate-900 dark:text-white">{t.legs.length}</div>
                          </div>
                          <div>
                            <div className="text-[11px] font-sans text-slate-500 dark:text-slate-400">Odds</div>
                            <div className="text-sm font-bold text-emerald-700 dark:text-emerald-400">
                              {t.combinedOdds >= 100
                                ? `${t.combinedOdds.toLocaleString('en-US', { maximumFractionDigits: 2 })}x`
                                : `${t.combinedOdds.toFixed(2)}x`}
                            </div>
                          </div>
                          {isBigOddsCard && (
                            <div>
                              <div className="text-[11px] font-sans text-slate-500 dark:text-slate-400">₦100 Return</div>
                              <div className="text-sm font-bold text-amber-700 dark:text-amber-400">
                                {formatNgnPayout(t.combinedOdds, 100)}
                              </div>
                            </div>
                          )}
                          <div>
                            <div className="text-[11px] font-sans text-slate-500 dark:text-slate-400">Hit Prob</div>
                            <div className="text-sm font-semibold text-slate-900 dark:text-white">
                              {formatSlipHitProb(hitProbVal)}
                            </div>
                          </div>
                          <div>
                            <div className="text-[11px] font-sans text-slate-500 dark:text-slate-400">Avg Margin</div>
                            <div className="text-sm font-semibold text-slate-700 dark:text-slate-200">
                              {typeof t.avgMarketMargin === 'number'
                                ? `${(t.avgMarketMargin * 100).toFixed(2)}%`
                                : '—'}
                            </div>
                          </div>
                          <div>
                            <div className="text-[11px] font-sans text-slate-500 dark:text-slate-400">E[Ret]/100</div>
                            <div className="text-sm font-semibold text-amber-700 dark:text-amber-400">
                              {(t.expectedReturnPer100 ?? (1 + t.expectedValue) * 100).toFixed(1)}/100
                            </div>
                          </div>
                        </div>
                      )}
                    </div>

                    {t.legs.length > 0 && (
                      <>
                        <div className="overflow-x-auto">
                          <table className="w-full min-w-[640px] text-left text-xs">
                            <thead className="bg-slate-50 text-slate-500 dark:bg-slate-800/70 dark:text-slate-300 border-b border-slate-100 dark:border-slate-800">
                              <tr>
                                <th className="px-4 py-2 font-medium">#</th>
                                <th className="px-3 py-2 font-medium">Match &amp; League</th>
                                <th className="px-3 py-2 font-medium">Pick</th>
                                <th className="px-3 py-2 font-medium text-right whitespace-nowrap">Hit Prob</th>
                                <th className="px-3 py-2 font-medium text-right whitespace-nowrap">Margin</th>
                                <th className="px-4 py-2 font-medium text-right whitespace-nowrap">Odds</th>
                              </tr>
                            </thead>
                            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                              {t.legs.map((leg) => (
                                <tr key={leg.id}>
                                  <td className="px-4 py-2 font-mono text-slate-500">{leg.legOrder}</td>
                                  <td className="px-3 py-2">
                                    <div className="font-semibold text-slate-900 dark:text-white">{leg.fixture}</div>
                                    <div className="text-[11px] text-slate-500 dark:text-slate-400">
                                      {leg.sport} · {leg.competition} · {leg.startTime} WAT
                                    </div>
                                  </td>
                                  <td className="px-3 py-2 text-slate-800 dark:text-slate-200">
                                    <div>
                                      {leg.market}: <strong>{leg.selection}</strong>
                                    </div>
                                    {leg.lane === 'SUPPORTED' && (
                                      <div className="mt-0.5 text-[11px] text-amber-800 dark:text-amber-300">
                                        market-based (not independent) · Loss{' '}
                                        {(((leg.expectedLossRate ?? 1 - leg.pCons) * 100)).toFixed(1)}%
                                      </div>
                                    )}
                                    {leg.resultsTrackingAvailable === false && (
                                      <div className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
                                        {leg.resultsTrackingNote ?? 'results tracking not yet available'}
                                      </div>
                                    )}
                                  </td>
                                  <td className="px-3 py-2 text-right font-mono tabular-nums text-slate-600 dark:text-slate-300 whitespace-nowrap">
                                    {(leg.pRaw * 100).toFixed(1)}%
                                  </td>
                                  <td className="px-3 py-2 text-right font-mono tabular-nums text-slate-600 dark:text-slate-300 whitespace-nowrap">
                                    {typeof leg.marketMargin === 'number'
                                      ? `${(leg.marketMargin * 100).toFixed(2)}%`
                                      : '—'}
                                  </td>
                                  <td className="px-4 py-2 text-right font-mono tabular-nums font-bold text-emerald-700 dark:text-emerald-400 whitespace-nowrap">
                                    {leg.odds.toFixed(2)}
                                  </td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>

                        <div className="border-t border-slate-100 bg-slate-50/70 px-5 py-3 dark:border-slate-800 dark:bg-slate-800/30 flex flex-col gap-2">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex flex-wrap items-center gap-2 text-xs">
                              <span className="text-slate-500 dark:text-slate-400">Booking Code:</span>
                              <span className="font-mono text-sm font-bold text-slate-900 dark:text-white">
                                {t.bookingCode ?? 'Pending mint'}
                              </span>
                              {t.bookingCode && (
                                <button
                                  type="button"
                                  onClick={async () => {
                                    try {
                                      await navigator.clipboard.writeText(t.bookingCode ?? '');
                                      setCopiedTicketId(t.id);
                                      setTimeout(() => setCopiedTicketId(null), 1500);
                                    } catch {
                                      // ignore
                                    }
                                  }}
                                  className="inline-flex items-center gap-1 rounded border border-slate-300 bg-white px-2 py-0.5 text-[11px] text-slate-700 dark:border-slate-600 dark:bg-slate-900 dark:text-slate-200 cursor-pointer"
                                >
                                  {copiedTicketId === t.id ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
                                  <span>{copiedTicketId === t.id ? 'Copied' : 'Copy'}</span>
                                </button>
                              )}
                              <a
                                href={openUrl}
                                target="_blank"
                                rel="noreferrer"
                                className="inline-flex items-center gap-1 text-[11px] font-medium text-emerald-700 dark:text-emerald-400 hover:underline"
                              >
                                <ExternalLink className="h-3 w-3" />
                                <span>Open SportyBet</span>
                              </a>
                            </div>
                            <button
                              type="button"
                              disabled={busyAction !== null}
                              onClick={() => void handleGenerateStage4Code(t.id)}
                              className="rounded-md bg-slate-900 px-3 py-1.5 text-[11px] font-semibold text-white hover:bg-slate-800 disabled:opacity-50 dark:bg-emerald-700 cursor-pointer"
                            >
                              {busyAction === `s4-code-${t.id}` ? 'Minting...' : t.bookingCode ? 'Verify Code' : 'Generate Code'}
                            </button>
                          </div>
                          {slipFeedback && (
                            <p className={`text-[11px] ${slipFeedback.tone === 'ok' ? 'text-emerald-700 dark:text-emerald-400' : slipFeedback.tone === 'warn' ? 'text-amber-700 dark:text-amber-300' : 'text-rose-700 dark:text-rose-400'}`}>
                              {slipFeedback.text}
                            </p>
                          )}
                        </div>
                      </>
                    )}
                  </article>
                );
              })}
            </div>
          )}
        </div>
      </section>

      {/* SECTION 2: Code History (Won / Lost / Pending) */}
      <section
        data-testid="sportybet-ticket-history"
        className="overflow-hidden rounded-xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900"
      >
        <div className="border-b border-slate-200 px-5 py-4 dark:border-slate-800 flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
          <div>
            <h2 className="text-base font-semibold text-slate-900 dark:text-white">
              Code History — Won / Lost / Pending
            </h2>
            <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
              Tracks every generated SportyBet booking code and updates automatically as matches finish.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-4">
            {historyData && (
              <div className="flex flex-wrap items-center gap-3 text-xs font-mono tabular-nums">
                <span>Total: {historyData.totals.totalTickets}</span>
                <span className="text-emerald-700 dark:text-emerald-400">Won: {historyData.totals.won}</span>
                <span className="text-rose-700 dark:text-rose-400">Lost: {historyData.totals.lost}</span>
                <span className="text-amber-700 dark:text-amber-300">Pending: {historyData.totals.pending}</span>
              </div>
            )}
            <button
              type="button"
              data-testid="verify-all-codes-btn"
              disabled={busyAction !== null}
              onClick={() => void handleVerifyAllHistoryCodes()}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-800 hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100 dark:hover:bg-slate-700 whitespace-nowrap shrink-0 cursor-pointer"
            >
              <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{busyAction === 'verify-history-codes' ? 'Checking...' : 'Update Won / Lost'}</span>
            </button>
          </div>
        </div>

        {historyFeedback && (
          <div
            data-testid="history-verify-feedback"
            className={`border-b px-5 py-2.5 text-xs ${
              historyFeedback.tone === 'ok'
                ? 'border-emerald-200 bg-emerald-50/70 text-emerald-800 dark:border-emerald-900/50 dark:bg-emerald-950/30 dark:text-emerald-300'
                : 'border-amber-200 bg-amber-50/80 text-amber-800 dark:border-amber-900/50 dark:bg-amber-950/30 dark:text-amber-300'
            }`}
          >
            {historyFeedback.text}
          </div>
        )}

        <div className="overflow-x-auto max-h-[480px]">
          <table className="w-full text-left text-xs">
            <thead className="sticky top-0 bg-slate-50 dark:bg-slate-800 border-b border-slate-200 text-slate-500 dark:border-slate-700 dark:text-slate-300">
              <tr>
                <th className="px-4 py-2.5 font-medium">Date</th>
                <th className="px-3 py-2.5 font-medium">Slip Type</th>
                <th className="px-3 py-2.5 font-medium">Code</th>
                <th className="px-3 py-2.5 font-medium">Result</th>
                <th className="px-3 py-2.5 font-medium text-right">Odds</th>
                <th className="px-3 py-2.5 font-medium text-right">Legs (W/L/P)</th>
                <th className="px-4 py-2.5 font-medium">Matches</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {!historyData || historyData.slips.length === 0 ? (
                <tr>
                  <td colSpan={7} className="px-4 py-8 text-center text-slate-500">
                    No SportyBet codes recorded yet.
                  </td>
                </tr>
              ) : (
                historyData.slips.map((t) => {
                  const strictStatus = normalizeCodeOutcomeStatus(t.settlementStatus);
                  const w = t.selections.filter((s) => s.legStatus === 'WON').length;
                  const l = t.selections.filter((s) => s.legStatus === 'LOST').length;
                  const p = t.selections.filter(
                    (s) => s.legStatus === 'PENDING' || s.legStatus === 'RESULT UNCONFIRMED'
                  ).length;
                  const lostNames = t.selections
                    .filter((s) => s.legStatus === 'LOST')
                    .map((s) => s.fixture);
                  return (
                    <tr key={t.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                      <td className="px-4 py-2.5 font-mono whitespace-nowrap">{t.dateKey}</td>
                      <td className="px-3 py-2.5 font-medium whitespace-nowrap">
                        {t.categoryLabel}
                      </td>
                      <td className="px-3 py-2.5 font-mono font-bold whitespace-nowrap">
                        {t.bookingCode ?? '—'}
                      </td>
                      <td className={`px-3 py-2.5 font-semibold whitespace-nowrap ${getTicketStatusColorClass(strictStatus)}`}>
                        {formatTicketStatusIndicator(strictStatus)}
                      </td>
                      <td className="px-3 py-2.5 text-right font-mono tabular-nums whitespace-nowrap">
                        {t.combinedOdds > 0 ? `${t.combinedOdds.toFixed(2)}x` : '—'}
                      </td>
                      <td className="px-3 py-2.5 text-right font-mono tabular-nums whitespace-nowrap">
                        {t.selections.length} ({w}/{l}/{p})
                      </td>
                      <td className="px-4 py-2.5 text-slate-600 dark:text-slate-300">
                        <div className="text-[11px] text-slate-800 dark:text-slate-200">
                          {t.selections.map((s) => `${s.fixture} (${s.ourSelection})`).join(' · ')}
                        </div>
                        {lostNames.length > 0 && (
                          <div className="text-[11px] text-rose-700 dark:text-rose-400">
                            Cut by: {lostNames.join(', ')}
                          </div>
                        )}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </section>

      {/* Collapsible Toggle for All Other Desk Sections & Diagnostics */}
      <div className="pt-2">
        <button
          type="button"
          data-testid="toggle-advanced-desk-tools-btn"
          onClick={() => setShowAdvancedTools((v) => !v)}
          className="inline-flex items-center gap-2 rounded-lg border border-slate-200 bg-white px-4 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300 dark:hover:bg-slate-800 cursor-pointer"
        >
          {showAdvancedTools ? <ChevronUp className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}
          <span>
            {showAdvancedTools
              ? 'Hide Advanced Tools, Matrix & Diagnostics'
              : 'Show Advanced Tools, Diagnostics & Full Pool'}
          </span>
        </button>
      </div>

      {showAdvancedTools && (
        <div className="space-y-6" data-testid="advanced-desk-tools-drawer">
          <div className="rounded-xl border border-slate-200 bg-white px-5 py-3.5 dark:border-slate-800 dark:bg-slate-900 flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="flex flex-wrap items-center gap-3 text-slate-600 dark:text-slate-300">
              <span className="font-semibold text-slate-800 dark:text-slate-100">
                Policy: <span className="font-mono">{deskData?.activePolicyVersion ?? 'policy-v4.0.0'}</span>
              </span>
              <span aria-hidden="true">·</span>
              <span>
                Validated Scopes:{' '}
                <span className="font-mono font-semibold text-emerald-700 dark:text-emerald-400">
                  {validationRows.filter((r) => r.status === 'VALIDATED' || r.status === 'PRODUCTION_READY').length}
                </span>
                /{validationRows.length}
              </span>
              <span aria-hidden="true">·</span>
              <span>
                Approved: <strong className="font-mono">{approvedCount}</strong>
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={busyAction !== null}
                onClick={() => void handleVerifyCandidates()}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-800 hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100 cursor-pointer"
              >
                <span>{busyAction === 'verify-candidates' ? 'Checking...' : 'Re-verify Odds'}</span>
              </button>
              <button
                type="button"
                disabled={busyAction !== null || verifiedCandidates.length === 0}
                onClick={() => void handleBuildStage4Tickets()}
                className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50 dark:bg-emerald-700 cursor-pointer"
              >
                <span>{busyAction === 'stage4-build' ? 'Building...' : 'Rebuild Matrix'}</span>
              </button>
              <button
                type="button"
                data-testid="toggle-validation-registry-btn"
                onClick={() => setShowValidationDrawer((v) => !v)}
                className="inline-flex items-center gap-1 rounded-md border border-slate-200 px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300 cursor-pointer"
              >
                {showValidationDrawer ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
                <span>Validation Registry</span>
              </button>
            </div>
          </div>

          {showValidationDrawer && validationRows.length > 0 && (
            <div
              data-testid="validation-registry-drawer"
              className="overflow-x-auto rounded-lg border border-slate-200 bg-white dark:border-slate-700 dark:bg-slate-900"
            >
              <table className="w-full min-w-[720px] text-left text-[11px]">
                <thead className="bg-slate-50 text-slate-600 dark:bg-slate-800 dark:text-slate-300 border-b border-slate-200 dark:border-slate-700">
                  <tr>
                    <th className="px-3 py-2 font-medium whitespace-nowrap">Sport</th>
                    <th className="px-3 py-2 font-medium whitespace-nowrap">Competition Scope</th>
                    <th className="px-3 py-2 font-medium whitespace-nowrap">Market Family</th>
                    <th className="px-3 py-2 font-medium whitespace-nowrap">Status</th>
                    <th className="px-3 py-2 font-medium text-right whitespace-nowrap">n / Brier / ECE</th>
                    <th className="px-3 py-2 font-medium">Restriction / Settlement Note</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {validationRows.map((row) => (
                    <tr key={row.id}>
                      <td className="px-3 py-2 font-medium text-slate-900 dark:text-white whitespace-nowrap">{row.sport}</td>
                      <td className="px-3 py-2 text-slate-600 dark:text-slate-300 whitespace-nowrap">{row.competitionGroup}</td>
                      <td className="px-3 py-2 font-mono text-slate-800 dark:text-slate-200 whitespace-nowrap">{row.marketFamily}</td>
                      <td className="px-3 py-2 font-mono font-semibold whitespace-nowrap">{row.status}</td>
                      <td className="px-3 py-2 text-right font-mono tabular-nums text-slate-700 dark:text-slate-300 whitespace-nowrap">
                        {row.sampleSize} / {row.brierScore !== null ? row.brierScore.toFixed(3) : '—'} /{' '}
                        {row.calibrationEce !== null ? row.calibrationEce.toFixed(3) : '—'}
                      </td>
                      <td className="px-3 py-2 text-slate-600 dark:text-slate-400">{row.missingEvidenceSummary}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {deskData?.deskDiagnostics && (
            <section
              data-testid="desk-diagnostics-banner"
              className={`rounded-xl border px-5 py-3.5 text-xs ${
                deskData.deskDiagnostics.reasons.length > 0
                  ? 'border-amber-200 bg-amber-50/70 text-amber-950 dark:border-amber-900/60 dark:bg-amber-950/30 dark:text-amber-100'
                  : 'border-emerald-200 bg-emerald-50/50 text-emerald-950 dark:border-emerald-900/60 dark:bg-emerald-950/20 dark:text-emerald-100'
              }`}
            >
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1 font-mono text-[11px]">
                <span>Auto Codes: <strong>{deskData.deskDiagnostics.autoBookingCodesEnabled ? 'ON' : 'OFF'}</strong></span>
                <span>Probe: <strong>{deskData.deskDiagnostics.probeStatus}</strong></span>
                <span>Breaker: <strong>{deskData.deskDiagnostics.circuitBreakerState}</strong></span>
                <span>Qualified Picks: <strong>{deskData.deskDiagnostics.qualifiedCandidatesCount}</strong></span>
                <span>Tickets / Codes: <strong>{deskData.deskDiagnostics.activeTicketsCount} / {deskData.deskDiagnostics.mintedCodesCount}</strong></span>
              </div>
              {deskData.deskDiagnostics.blockedReadiness && deskData.deskDiagnostics.blockedReadiness.length > 0 && (
                <div className="mt-2.5">
                  <button
                    type="button"
                    data-testid="toggle-blocked-readiness-btn"
                    onClick={() => setShowBlockedReadiness((v) => !v)}
                    className="inline-flex items-center gap-1 rounded-md border border-slate-300/80 bg-white/80 px-2.5 py-1 text-[11px] font-medium text-slate-700 hover:bg-white dark:border-slate-700 dark:bg-slate-900/70 dark:text-slate-300 cursor-pointer"
                  >
                    {showBlockedReadiness ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
                    <span>{showBlockedReadiness ? 'Hide' : 'Show'} Blocked Sports &amp; Markets ({deskData.deskDiagnostics.blockedReadiness.length})</span>
                  </button>
                  {showBlockedReadiness && (
                    <div data-testid="desk-blocked-readiness" className="mt-2 overflow-x-auto rounded-lg border border-slate-200/80 bg-white/90 dark:border-slate-700/80 dark:bg-slate-900/80">
                      <table className="w-full text-left text-[11px]">
                        <thead className="border-b border-slate-200/70 bg-slate-50/80 text-slate-600 dark:border-slate-800 dark:bg-slate-800/50 dark:text-slate-300">
                          <tr>
                            <th className="px-3 py-1.5 font-medium">Sport</th>
                            <th className="px-3 py-1.5 font-medium">Market</th>
                            <th className="px-3 py-1.5 font-medium text-right">Today</th>
                            <th className="px-3 py-1.5 font-medium text-right">Settled</th>
                            <th className="px-3 py-1.5 font-medium">Missing Piece</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
                          {deskData.deskDiagnostics.blockedReadiness.slice(0, 12).map((row) => (
                            <tr key={`${row.sport}::${row.marketFamily}`}>
                              <td className="px-3 py-1.5 font-medium">{row.sport}</td>
                              <td className="px-3 py-1.5">{row.marketFamily}</td>
                              <td className="px-3 py-1.5 text-right font-mono">{row.candidateCount}</td>
                              <td className="px-3 py-1.5 text-right font-mono">{row.progressLabel}</td>
                              <td className="px-3 py-1.5 text-slate-600 dark:text-slate-400">{row.missingPieceSummary}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              )}
            </section>
          )}

      {/* Multi-Sport Ticket Builder Matrix (3 Risk Profiles x 4 Target Tiers) */}
      <section
        data-testid="stage4-ticket-builder"
        className="rounded-xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900 overflow-hidden"
      >
        <div className="border-b border-slate-200 px-5 py-4 dark:border-slate-800 flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
          <div>
            <h2 className="text-base font-semibold text-slate-900 dark:text-white">
              Tickets to Approve — Multi-Sport Ticket Matrix ({STAGE4_RISK_TABS.find((t) => t.id === selectedRiskProfile)?.label})
            </h2>
            <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
              Evidence-based multi-sport tickets ranked strictly on conservative EV, calibrated joint probability, and correlation haircuts. Click <strong>Approve Ticket</strong> on an upcoming ticket below to move it directly into <strong>Bet Slips</strong>.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              data-testid="stage4-evaluate-btn"
              disabled={busyAction !== null}
              onClick={() => void handleEvaluateStage4()}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-800 hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100 dark:hover:bg-slate-700 whitespace-nowrap shrink-0 cursor-pointer"
            >
              <span>{busyAction === 'stage4-evaluate' ? 'Evaluating...' : 'Evaluate Pool'}</span>
            </button>
            <button
              type="button"
              data-testid="stage4-build-btn"
              disabled={busyAction !== null || verifiedCandidates.length === 0}
              onClick={() => void handleBuildStage4Tickets()}
              className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3.5 py-2 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-50 dark:bg-emerald-700 dark:hover:bg-emerald-800 whitespace-nowrap shrink-0 cursor-pointer"
            >
              <span>{busyAction === 'stage4-build' ? 'Building Matrix...' : 'Build 3×4 Ticket Matrix'}</span>
            </button>
          </div>
        </div>

        {/* Risk Profile Selector Tabs */}
        <div className="border-b border-slate-100 px-5 py-2.5 dark:border-slate-800 flex flex-wrap items-center gap-2">
          {STAGE4_RISK_TABS.map((tab) => (
            <button
              key={tab.id}
              type="button"
              data-testid={`risk-tab-${tab.id}`}
              onClick={() => setSelectedRiskProfile(tab.id)}
              className={`rounded-lg px-3 py-1.5 text-left text-xs transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                selectedRiskProfile === tab.id
                  ? 'bg-slate-900 text-white dark:bg-emerald-700'
                  : 'border border-slate-200 text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800'
              }`}
            >
              <span className="font-semibold">{tab.label}</span>
              <span className="ml-2 text-[11px] opacity-80">{tab.floor}</span>
            </button>
          ))}
        </div>

        {profileTickets.length === 0 ? (
          <div className="px-5 py-6 text-xs text-slate-500 dark:text-slate-400">
            No multi-sport tickets persisted for {effectiveDate} yet. Verify candidates on SportyBet Nigeria and click <strong>Build 3×4 Ticket Matrix</strong> to generate explainable tickets across all risk profiles.
          </div>
        ) : (
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 p-5">
            {profileTickets.map((t) => {
              const isExpanded = Boolean(expandedTicketIds[t.id]);
              const kickoffInfo = getTicketKickoffStatus(t, effectiveDate);
              const cardFeedback = ticketFeedbackById[t.id];
              const approveBlockedByKickoff =
                t.approvalStatus !== 'APPROVED' && (kickoffInfo.hasStartedLeg || kickoffInfo.isExpiredCode);
              return (
                <article
                  key={t.id}
                  data-testid={`stage4-ticket-${t.riskProfile}-${t.targetTier}`}
                  className="rounded-lg border border-slate-200 bg-slate-50/50 dark:border-slate-700 dark:bg-slate-800/40 flex flex-col justify-between overflow-hidden"
                >
                  <div>
                    <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-700 flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <div className="text-[11px] font-mono text-slate-500 dark:text-slate-400">
                          {STAGE4_TIER_LABELS[t.targetTier]} · v{t.version}
                        </div>
                        <div className="mt-0.5 flex flex-wrap items-center gap-2 text-xs">
                          <span
                            className={`font-semibold ${
                              t.status === 'READY'
                                ? 'text-emerald-700 dark:text-emerald-400'
                                : t.status === 'SHORTFALL' || t.status === 'PARTIAL'
                                  ? 'text-amber-700 dark:text-amber-400'
                                  : 'text-slate-500 dark:text-slate-400'
                            }`}
                          >
                            {t.status}
                          </span>
                          <span aria-hidden="true">·</span>
                          <span className="font-mono tabular-nums font-bold text-slate-900 dark:text-white">
                            {t.combinedOdds > 0 ? `${t.combinedOdds.toFixed(2)}x` : '—'}
                          </span>
                          <span aria-hidden="true">·</span>
                          <span className="font-mono tabular-nums text-slate-600 dark:text-slate-300">
                            {t.legs.length} leg(s)
                          </span>
                        </div>
                      </div>
                      <div className="text-right font-mono tabular-nums text-[11px] text-slate-600 dark:text-slate-300">
                        <div>
                          Hit:{' '}
                          <strong className="text-slate-900 dark:text-white">
                            {((t.hitProbability ?? t.pJoint) * 100).toFixed(1)}%
                          </strong>{' '}
                          <span className="text-slate-400">
                            (pCons {(t.pJoint * 100).toFixed(1)}%)
                          </span>
                        </div>
                        <div>
                          E[Return]:{' '}
                          <strong
                            className={
                              (t.expectedReturnPer100 ?? (1 + t.expectedValue) * 100) >= 100
                                ? 'text-emerald-700 dark:text-emerald-400'
                                : (t.expectedReturnPer100 ?? (1 + t.expectedValue) * 100) >= 86
                                  ? 'text-slate-900 dark:text-white'
                                  : 'text-amber-700 dark:text-amber-400'
                            }
                          >
                            {(t.expectedReturnPer100 ?? (1 + t.expectedValue) * 100).toFixed(1)}/100
                          </strong>
                          {typeof t.avgMarketMargin === 'number' && (
                            <span className="ml-1.5 text-slate-500 dark:text-slate-400">
                              · Avg margin {(t.avgMarketMargin * 100).toFixed(2)}%
                            </span>
                          )}
                        </div>
                      </div>
                    </div>

                    {t.shortfallReason && (
                      <div className="mx-4 mt-3 rounded-md border border-amber-200 bg-amber-50/70 px-3 py-2 text-[11px] text-amber-900 dark:border-amber-800 dark:bg-amber-950/30 dark:text-amber-200">
                        <AlertTriangle className="inline h-3.5 w-3.5 mr-1 -mt-0.5" aria-hidden="true" />
                        {t.shortfallReason}
                      </div>
                    )}

                    <div className="px-4 py-3 space-y-2">
                      {t.legs.length === 0 ? (
                        <p className="text-xs text-slate-500 dark:text-slate-400">{t.explanation}</p>
                      ) : (
                        t.legs.map((leg) => {
                          const legRet100 =
                            typeof leg.expectedReturnPer100 === 'number'
                              ? leg.expectedReturnPer100
                              : Number((100 * leg.pRaw * leg.odds).toFixed(1));
                          return (
                            <div
                              key={leg.id}
                              className="rounded-md border border-slate-200 bg-white px-3 py-2 text-xs dark:border-slate-700 dark:bg-slate-900"
                            >
                              <div className="flex items-start justify-between gap-2">
                                <div>
                                  <div className="text-[11px] text-slate-500 dark:text-slate-400">
                                    #{leg.legOrder} · <strong className="text-slate-700 dark:text-slate-200">{leg.sport}</strong> · {leg.competition} · {leg.startTime} WAT
                                  </div>
                                  <div className="font-semibold text-slate-900 dark:text-white">{leg.fixture}</div>
                                  <div className="text-slate-700 dark:text-slate-300">
                                    {leg.market}: <strong>{leg.selection}</strong>
                                  </div>
                                  <div className="mt-1 font-mono tabular-nums text-[11px] text-slate-600 dark:text-slate-300">
                                    E[Return] <strong>{legRet100.toFixed(1)}/100</strong>
                                    {typeof leg.marketMargin === 'number' && (
                                      <>
                                        {' '}· Margin <strong>{(leg.marketMargin * 100).toFixed(2)}%</strong>
                                      </>
                                    )}
                                    {' '}· Hit <strong>{(leg.pRaw * 100).toFixed(1)}%</strong>
                                  </div>
                                  {leg.lane === 'SUPPORTED' && (
                                    <div className="mt-0.5 text-[11px] font-medium text-amber-800 dark:text-amber-300">
                                      {leg.laneLabel ?? 'Supported (slightly below fair price)'} · Loss{' '}
                                      {(((leg.expectedLossRate ?? 1 - leg.pCons) * 100)).toFixed(1)}%
                                    </div>
                                  )}
                                  {leg.resultsTrackingAvailable === false && (
                                    <div className="mt-0.5 text-[11px] font-medium text-slate-600 dark:text-slate-400">
                                      Flag: {leg.resultsTrackingNote ?? 'results tracking not yet available'} (excluded from Supported scorecard)
                                    </div>
                                  )}
                                </div>
                                <div className="text-right font-mono tabular-nums shrink-0">
                                  <div className="font-bold text-emerald-700 dark:text-emerald-400">{leg.odds.toFixed(2)}</div>
                                  <div className="text-[11px] text-slate-500">
                                    pRaw {(leg.pRaw * 100).toFixed(0)}% → pCons {(leg.pCons * 100).toFixed(0)}%
                                  </div>
                                </div>
                              </div>
                            </div>
                          );
                        })
                      )}
                    </div>
                  </div>

                  {/* Ticket Actions & Explainability Footer */}
                  <div className="border-t border-slate-200 px-4 py-2.5 dark:border-slate-700 flex flex-col gap-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-1.5 text-xs">
                        <span className="font-mono text-[11px] text-slate-500 dark:text-slate-400">
                          Approval:{' '}
                          <strong
                            className={
                              t.approvalStatus === 'APPROVED'
                                ? 'text-emerald-700 dark:text-emerald-400'
                                : 'text-amber-700 dark:text-amber-400'
                            }
                          >
                            {t.approvalStatus ?? 'PENDING'}
                          </strong>
                        </span>
                        {t.bookingCode && (
                          <>
                            <span className="font-mono font-bold text-slate-900 dark:text-white ml-2">
                              {t.bookingCode}
                            </span>
                            <button
                              type="button"
                              onClick={async () => {
                                try {
                                  await navigator.clipboard.writeText(t.bookingCode ?? '');
                                  setCopiedTicketId(t.id);
                                  setTimeout(() => setCopiedTicketId(null), 1500);
                                } catch {
                                  // ignore
                                }
                              }}
                              className="inline-flex items-center gap-1 rounded border border-slate-300 px-1.5 py-0.5 text-[11px] text-slate-700 dark:border-slate-600 dark:text-slate-300 cursor-pointer"
                            >
                              {copiedTicketId === t.id ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
                              <span>{copiedTicketId === t.id ? 'Copied' : 'Copy'}</span>
                            </button>
                            {t.shareUrl && (
                              <a
                                href={t.shareUrl}
                                target="_blank"
                                rel="noreferrer"
                                className="inline-flex items-center gap-1 text-[11px] font-medium text-emerald-700 dark:text-emerald-400 hover:underline"
                              >
                                <ExternalLink className="h-3 w-3" />
                                <span>Load</span>
                              </a>
                            )}
                          </>
                        )}
                      </div>

                      <div className="flex flex-wrap items-center gap-1.5">
                        {t.legs.length > 0 && t.approvalStatus !== 'APPROVED' && (
                          <button
                            type="button"
                            data-testid={`approve-ticket-btn-${t.riskProfile}-${t.targetTier}`}
                            disabled={busyAction !== null || approveBlockedByKickoff}
                            title={kickoffInfo.reason ?? 'Approve this ticket and add it to Bet Slips'}
                            onClick={() => void handleApproveStage4Ticket(t.id, 'APPROVED')}
                            className="rounded-md bg-emerald-700 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-emerald-800 disabled:opacity-50 disabled:cursor-not-allowed whitespace-nowrap shrink-0 cursor-pointer"
                          >
                            {busyAction === `s4-approve-${t.id}`
                              ? 'Approving...'
                              : approveBlockedByKickoff
                                ? 'Kickoff Passed'
                                : 'Approve Ticket'}
                          </button>
                        )}
                        {t.legs.length > 0 && t.approvalStatus === 'APPROVED' && (
                          <>
                            <a
                              href="#approved-bet-slips"
                              className="rounded-md border border-emerald-200 bg-emerald-50 px-2 py-1 text-[11px] font-semibold text-emerald-800 hover:bg-emerald-100 dark:border-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300 whitespace-nowrap shrink-0"
                            >
                              In Bet Slips
                            </a>
                            <button
                              type="button"
                              disabled={busyAction !== null}
                              onClick={() => void handleGenerateStage4Code(t.id)}
                              className="rounded-md bg-slate-900 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-slate-800 disabled:opacity-50 dark:bg-emerald-700 whitespace-nowrap shrink-0 cursor-pointer"
                            >
                              {busyAction === `s4-code-${t.id}` ? 'Minting...' : 'Generate Code'}
                            </button>
                          </>
                        )}
                        <button
                          type="button"
                          onClick={() =>
                            setExpandedTicketIds((prev) => ({ ...prev, [t.id]: !prev[t.id] }))
                          }
                          className="rounded-md border border-slate-300 px-2 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-100 dark:border-slate-600 dark:text-slate-300 dark:hover:bg-slate-700 whitespace-nowrap shrink-0 cursor-pointer"
                        >
                          {isExpanded
                            ? 'Hide Audit'
                            : `Explain & Rejected (${t.rejectedAlternatives.length})`}
                        </button>
                      </div>
                    </div>

                    {approveBlockedByKickoff && kickoffInfo.reason && (
                      <p
                        data-testid={`kickoff-note-${t.riskProfile}-${t.targetTier}`}
                        className="rounded border border-amber-200 bg-amber-50/70 px-2.5 py-1.5 text-[11px] text-amber-900 dark:border-amber-800/70 dark:bg-amber-950/30 dark:text-amber-200"
                      >
                        {kickoffInfo.reason}
                      </p>
                    )}

                    {t.bookingCodeError && (
                      <p className="text-[11px] text-rose-700 dark:text-rose-400">{t.bookingCodeError}</p>
                    )}

                    {cardFeedback && (
                      <div
                        data-testid={`ticket-feedback-${t.riskProfile}-${t.targetTier}`}
                        className={`rounded border px-2.5 py-2 text-[11px] flex flex-col gap-2 ${
                          cardFeedback.tone === 'ok'
                            ? 'border-emerald-200 bg-emerald-50/70 text-emerald-900 dark:border-emerald-800 dark:bg-emerald-950/30 dark:text-emerald-200'
                            : cardFeedback.tone === 'warn'
                              ? 'border-amber-200 bg-amber-50/70 text-amber-900 dark:border-amber-800 dark:bg-amber-950/30 dark:text-amber-200'
                              : 'border-rose-200 bg-rose-50/70 text-rose-900 dark:border-rose-800 dark:bg-rose-950/30 dark:text-rose-200'
                        }`}
                      >
                        <span>{cardFeedback.text}</span>
                        {cardFeedback.needsPasscode && (
                          <form
                            onSubmit={(e) => {
                              e.preventDefault();
                              const cleaned = passcodeInput.trim();
                              if (!cleaned) return;
                              setStoredAdminPasscode(cleaned);
                              setNeedsPasscode(false);
                              void handleApproveStage4Ticket(t.id, 'APPROVED', cleaned);
                            }}
                            className="flex flex-wrap items-center gap-2"
                          >
                            <input
                              type="password"
                              value={passcodeInput}
                              onChange={(e) => setPasscodeInput(e.target.value)}
                              placeholder="Enter admin passcode"
                              aria-label="Admin passcode for ticket approval"
                              className="rounded border border-slate-300 bg-white px-2 py-1 text-[11px] text-slate-900 dark:border-slate-600 dark:bg-slate-900 dark:text-white"
                            />
                            <button
                              type="submit"
                              className="rounded bg-slate-900 px-2.5 py-1 text-[11px] font-semibold text-white dark:bg-emerald-700 cursor-pointer"
                            >
                              Save &amp; Approve
                            </button>
                          </form>
                        )}
                      </div>
                    )}

                    {isExpanded && (
                      <div className="mt-1 pt-2 border-t border-slate-200 dark:border-slate-700 space-y-2 text-[11px] text-slate-600 dark:text-slate-300">
                        <p>{t.explanation}</p>
                        {t.rejectedAlternatives.length > 0 && (
                          <div className="space-y-1">
                            <div className="font-semibold text-slate-800 dark:text-slate-200">
                              Rejected / Outscored Alternatives:
                            </div>
                            {t.rejectedAlternatives.slice(0, 6).map((alt) => (
                              <div key={alt.id} className="rounded bg-white px-2.5 py-1.5 border border-slate-200 dark:bg-slate-900 dark:border-slate-700">
                                <span className="font-mono font-semibold text-amber-700 dark:text-amber-400">
                                  [{alt.disposition}]
                                </span>{' '}
                                <strong>{alt.fixture}</strong> ({alt.sport} · {alt.market}): {alt.reasonText}
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </section>

      {/* Candidate Verification & Explicit User Approval Queue */}
      <section className="overflow-hidden rounded-xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
        <div className="border-b border-slate-200 px-5 py-4 dark:border-slate-800 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h2 className="text-base font-semibold text-slate-900 dark:text-white">
              Selection Approval Queue ({verifiedCandidates.length} verified on SportyBet Nigeria)
            </h2>
            <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
              {queueSummary.approvable.length} approvable · {queueSummary.alreadyApprovedCount} approved · {queueSummary.kickedOffCount} started · {queueSummary.negativeEvCount} negative EV. Use these controls to inspect live EV or apply manual approval and rejection overrides.
            </p>
          </div>
          {verifiedCandidates.length > 0 && (
            <div className="flex flex-wrap items-center gap-2 shrink-0">
              <button
                type="button"
                data-testid="approve-all-positive-ev-btn"
                disabled={busyAction !== null}
                onClick={() => {
                  const approvable = queueSummary.approvable.map((v) => ({
                    predictionId: v.predictionId,
                    approvalStatus: 'APPROVED' as const,
                  }));
                  void handleSetApproval(approvable, queueSummary.emptyMessage);
                }}
                className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-50 dark:bg-emerald-700 dark:hover:bg-emerald-800 cursor-pointer"
              >
                <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                <span>
                  {busyAction === 'approvals'
                    ? 'Updating...'
                    : `Approve All Positive-EV Picks (${queueSummary.approvable.length})`}
                </span>
              </button>
              {approvedCount > 0 && (
                <button
                  type="button"
                  disabled={busyAction !== null}
                  onClick={() =>
                    void handleSetApproval(
                      verifiedCandidates.map((v) => ({
                        predictionId: v.predictionId,
                        approvalStatus: 'PENDING' as const,
                      }))
                    )
                  }
                  className="rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800 cursor-pointer"
                >
                  Reset Approvals
                </button>
              )}
            </div>
          )}
        </div>

        {queueFeedback && (
          <div
            data-testid="approval-queue-feedback"
            className={`border-b px-5 py-2.5 text-xs flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between ${
              queueFeedback.tone === 'ok'
                ? 'border-emerald-200 bg-emerald-50/70 text-emerald-900 dark:border-emerald-900/50 dark:bg-emerald-950/30 dark:text-emerald-200'
                : queueFeedback.tone === 'warn'
                  ? 'border-amber-200 bg-amber-50/80 text-amber-900 dark:border-amber-900/50 dark:bg-amber-950/30 dark:text-amber-200'
                  : 'border-rose-200 bg-rose-50/80 text-rose-900 dark:border-rose-900/50 dark:bg-rose-950/30 dark:text-rose-200'
            }`}
          >
            <span>{queueFeedback.text}</span>
            {queueFeedback.needsPasscode && (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  const cleaned = passcodeInput.trim();
                  if (!cleaned) return;
                  setStoredAdminPasscode(cleaned);
                  setNeedsPasscode(false);
                  setQueueFeedback({
                    tone: 'ok',
                    text: 'Admin passcode saved for this session. Click Approve again to retry.',
                  });
                }}
                className="flex items-center gap-2 shrink-0"
              >
                <input
                  type="password"
                  value={passcodeInput}
                  onChange={(e) => setPasscodeInput(e.target.value)}
                  placeholder="Enter admin passcode"
                  aria-label="Admin passcode for selection approvals"
                  className="rounded-md border border-slate-300 bg-white px-2.5 py-1 text-xs text-slate-900 dark:border-slate-600 dark:bg-slate-900 dark:text-white"
                />
                <button
                  type="submit"
                  className="rounded-md bg-slate-900 px-2.5 py-1 text-xs font-semibold text-white dark:bg-emerald-700 cursor-pointer"
                >
                  Save Passcode
                </button>
              </form>
            )}
          </div>
        )}

        {verifiedCandidates.length === 0 ? (
          <div className="px-5 py-6 text-xs text-slate-500 dark:text-slate-400">
            No SportyBet-verified candidates loaded yet for {effectiveDate}. Click <strong>1. Verify Candidates</strong> above to check qualified picks against live SportyBet Nigeria markets.
          </div>
        ) : (
          <div className="overflow-x-auto max-h-[380px]">
            <table className="w-full text-left text-xs">
              <thead className="sticky top-0 bg-slate-50 dark:bg-slate-800 border-b border-slate-200 text-slate-500 dark:border-slate-700 dark:text-slate-300">
                <tr>
                  <th className="px-4 py-2.5 font-medium">Fixture &amp; Sport</th>
                  <th className="px-3 py-2.5 font-medium">Market / Pick</th>
                  <th className="px-3 py-2.5 font-medium">Tier / pRaw → pCons</th>
                  <th className="px-3 py-2.5 font-medium text-right">DQ %</th>
                  <th className="px-3 py-2.5 font-medium text-right">Source Odds</th>
                  <th className="px-3 py-2.5 font-medium text-right">SportyBet Live</th>
                  <th className="px-3 py-2.5 font-medium text-right">Live EV</th>
                  <th className="px-3 py-2.5 font-medium">Binding / Approval</th>
                  <th className="px-4 py-2.5 font-medium text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {verifiedCandidates.map((v) => {
                  const pred = predById.get(v.predictionId);
                  const evRec = evalByPredId.get(v.predictionId);
                  const boundApp = boundApprovalsMap[v.predictionId];
                  const currentApproval =
                    boundApp?.approvalStatus ?? approvalsMap[v.predictionId]?.approvalStatus ?? 'PENDING';
                  const rowInfo = classifyCandidateForBulkApproval({
                    verification: v,
                    prediction: pred,
                    evaluation: evRec,
                    approvalStatus: currentApproval,
                    dateKey: effectiveDate,
                  });
                  const pConsVal = evRec?.pCons ?? pred?.estimatedProbability ?? null;
                  const liveEv =
                    evRec?.evCons ??
                    (pred && v.sportybetOdds !== null
                      ? pred.estimatedProbability * v.sportybetOdds - 1
                      : null);
                  const conf = pred ? getConfidenceStyle(pred.confidence) : null;
                  return (
                    <tr key={v.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                      <td className="px-4 py-2.5">
                        <div className="font-semibold text-slate-900 dark:text-white">{v.fixture}</div>
                        <div className="text-[11px] text-slate-500">
                          {v.sport} · {v.competition} · {v.sportybetStartTime ?? v.startTime} WAT
                        </div>
                      </td>
                      <td className="px-3 py-2.5">
                        <div className="font-medium text-slate-800 dark:text-slate-200">
                          {v.market}: {v.selection}
                        </div>
                        <div className="text-[11px] text-slate-500">
                          SB: {v.sportybetMarketDesc} ({v.sportybetOutcomeDesc})
                        </div>
                      </td>
                      <td className="px-3 py-2.5">
                        {conf && <div className={`font-semibold ${conf.textClass}`}>{conf.shortLabel}</div>}
                        <div className="font-mono tabular-nums text-slate-700 dark:text-slate-300">
                          {pred ? formatPercent(pred.estimatedProbability) : '—'}
                          {pConsVal !== null ? ` → ${formatPercent(pConsVal)}` : ''}
                        </div>
                      </td>
                      <td className="px-3 py-2.5 text-right font-mono tabular-nums text-slate-700 dark:text-slate-300">
                        {evRec ? `${Math.round(evRec.dataQualityScore * 100)}%` : '—'}
                      </td>
                      <td className="px-3 py-2.5 text-right font-mono tabular-nums">
                        {formatOdds(v.sourceOdds)}
                      </td>
                      <td className="px-3 py-2.5 text-right font-mono tabular-nums font-semibold">
                        <span>{formatOdds(v.sportybetOdds)}</span>
                        {v.oddsDeltaPercent !== null && (
                          <span
                            className={`ml-1 text-[11px] ${
                              v.oddsDeltaPercent >= 0
                                ? 'text-emerald-700 dark:text-emerald-400'
                                : 'text-amber-700 dark:text-amber-400'
                            }`}
                          >
                            ({v.oddsDeltaPercent >= 0 ? '+' : ''}
                            {v.oddsDeltaPercent.toFixed(1)}%)
                          </span>
                        )}
                      </td>
                      <td
                        className={`px-3 py-2.5 text-right font-mono tabular-nums font-semibold ${
                          liveEv === null
                            ? 'text-slate-400'
                            : liveEv >= 0
                              ? 'text-emerald-700 dark:text-emerald-400'
                              : 'text-rose-700 dark:text-rose-400'
                        }`}
                      >
                        {formatEv(liveEv)}
                      </td>
                      <td className="px-3 py-2.5 font-mono">
                        <div
                          className={`font-semibold ${
                            currentApproval === 'APPROVED'
                              ? 'text-emerald-700 dark:text-emerald-400'
                              : currentApproval === 'REJECTED'
                                ? 'text-rose-700 dark:text-rose-400'
                                : 'text-amber-700 dark:text-amber-400'
                          }`}
                        >
                          {currentApproval}
                        </div>
                        {boundApp?.oddsSnapshotId && (
                          <div className="text-[10px] text-slate-400">
                            r{boundApp.predictionRevision} · {boundApp.oddsSnapshotId.slice(0, 8)}
                          </div>
                        )}
                        {currentApproval !== 'APPROVED' && rowInfo.bucket !== 'APPROVABLE' && (
                          <div className="text-[10px] font-sans text-slate-500 dark:text-slate-400">
                            {rowInfo.bucket === 'KICKED_OFF'
                              ? 'Kickoff passed'
                              : rowInfo.bucket === 'NEGATIVE_EV'
                                ? 'Negative EV'
                                : 'Ineligible'}
                          </div>
                        )}
                      </td>
                      <td className="px-4 py-2.5 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-1.5">
                          <button
                            type="button"
                            disabled={busyAction !== null || rowInfo.bucket !== 'APPROVABLE'}
                            title={rowInfo.reason}
                            onClick={() =>
                              void handleSetApproval([
                                { predictionId: v.predictionId, approvalStatus: 'APPROVED' },
                              ])
                            }
                            className="inline-flex items-center gap-1 rounded border border-emerald-200 bg-emerald-50 px-2 py-1 text-[11px] font-semibold text-emerald-800 hover:bg-emerald-100 disabled:opacity-50 disabled:cursor-not-allowed dark:border-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300 cursor-pointer"
                          >
                            <Check className="h-3 w-3" aria-hidden="true" />
                            <span>Approve</span>
                          </button>
                          <button
                            type="button"
                            disabled={busyAction !== null || currentApproval === 'REJECTED'}
                            onClick={() =>
                              void handleSetApproval([
                                { predictionId: v.predictionId, approvalStatus: 'REJECTED' },
                              ])
                            }
                            className="inline-flex items-center gap-1 rounded border border-rose-200 bg-rose-50 px-2 py-1 text-[11px] font-semibold text-rose-800 hover:bg-rose-100 disabled:opacity-50 dark:border-rose-800 dark:bg-rose-950/40 dark:text-rose-300 cursor-pointer"
                          >
                            <XCircle className="h-3 w-3" aria-hidden="true" />
                            <span>Reject</span>
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}

        {((deskData?.unavailableVerifications.length ?? 0) > 0 ||
          (deskData?.deskDiagnostics?.unknownCompetitions?.length ?? 0) > 0) && (
          <div
            data-testid="desk-matching-alerts"
            className="border-t border-slate-100 px-5 py-2.5 dark:border-slate-800 space-y-2"
          >
            <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
              {(deskData?.unavailableVerifications.length ?? 0) > 0 ? (
                <button
                  type="button"
                  onClick={() => setShowUnavailable((s) => !s)}
                  className="text-xs font-medium text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white cursor-pointer"
                >
                  {showUnavailable ? 'Hide' : 'Show'} {deskData?.unavailableVerifications.length} excluded/unavailable SportyBet checks
                </button>
              ) : (
                <span className="text-xs font-medium text-slate-600 dark:text-slate-400">
                  Sport classification &amp; matching alerts
                </span>
              )}
              {(deskData?.deskDiagnostics?.unmatchedReasonBreakdown?.length ?? 0) > 0 && (
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1 font-mono text-[11px] text-amber-700 dark:text-amber-400">
                  {deskData!.deskDiagnostics!.unmatchedReasonBreakdown!.map((item) => (
                    <span key={item.code}>
                      {item.code}: {item.count}
                    </span>
                  ))}
                </div>
              )}
            </div>
            {(deskData?.deskDiagnostics?.unknownCompetitions?.length ?? 0) > 0 && (
              <div className="rounded-lg border border-amber-200 bg-amber-50/70 px-3 py-2 text-[11px] text-amber-900 dark:border-amber-900/50 dark:bg-amber-950/30 dark:text-amber-200">
                <div className="font-semibold">
                  Unmapped / Unknown competitions ({deskData!.deskDiagnostics!.unknownCompetitions!.reduce((sum, x) => sum + x.count, 0)} pick(s)):
                </div>
                <div className="mt-0.5 text-amber-800 dark:text-amber-300">
                  {deskData!.deskDiagnostics!.unknownCompetitions!
                    .map((c) => `${c.competition} (${c.count})`)
                    .join(' · ')}
                </div>
              </div>
            )}
            {showUnavailable && (deskData?.unavailableVerifications.length ?? 0) > 0 && (
              <div className="mt-2 space-y-1.5 text-[11px] text-slate-600 dark:text-slate-400">
                {deskData?.unavailableVerifications.slice(0, 30).map((u) => (
                  <div key={u.id}>
                    <strong>{u.fixture}</strong> ({u.sport} · {u.market}: {u.selection}) —{' '}
                    <span className="font-mono font-semibold text-amber-700 dark:text-amber-400">
                      {u.notFoundReasonCode ?? u.availabilityStatus}
                    </span>
                    : {u.notes}
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </section>

      <Stage4TicketsPanel
        dateKey={effectiveDate || lagosDateKey}
        stage4Tickets={stage4Tickets}
      />

      {/* Desk Scorecard: Predicted vs Actual Hit Rate, Brier Score, and ROI per lane */}
      <section
        data-testid="desk-lane-scorecard"
        className="overflow-hidden rounded-xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900"
      >
        <div className="border-b border-slate-200 px-5 py-4 dark:border-slate-800 flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h2 className="text-base font-semibold text-slate-900 dark:text-white">
              Desk Scorecard by Lane
            </h2>
            <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
              Predicted vs actual hit rate, Brier score, and flat-unit ROI for Value and Supported legs.
            </p>
          </div>
          {scorecard && (
            <div className="text-xs font-medium text-slate-700 dark:text-slate-300">
              Supported lane:{' '}
              <span
                className={
                  scorecard.supportedLaneAutoDisabled
                    ? 'text-rose-600 dark:text-rose-400'
                    : scorecard.supportedLaneEnabled
                      ? 'text-emerald-700 dark:text-emerald-400'
                      : 'text-slate-500 dark:text-slate-400'
                }
              >
                {scorecard.supportedLaneAutoDisabled
                  ? 'Auto-disabled'
                  : scorecard.supportedLaneEnabled
                    ? 'Enabled'
                    : 'Disabled (flag off)'}
              </span>
            </div>
          )}
        </div>
        {scorecard?.supportedLaneAutoDisabled && scorecard.supportedLaneAutoDisableReason && (
          <div className="border-b border-rose-200 bg-rose-50 px-5 py-2.5 text-xs text-rose-800 dark:border-rose-900/50 dark:bg-rose-950/30 dark:text-rose-300">
            Auto-disable triggered: {scorecard.supportedLaneAutoDisableReason}
          </div>
        )}
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="bg-slate-50 text-slate-600 dark:bg-slate-800/50 dark:text-slate-300">
              <tr>
                <th className="px-5 py-2.5 font-medium">Lane</th>
                <th className="px-3 py-2.5 font-medium text-right">Settled (W–L)</th>
                <th className="px-3 py-2.5 font-medium text-right">Pending</th>
                <th className="px-3 py-2.5 font-medium text-right">Predicted</th>
                <th className="px-3 py-2.5 font-medium text-right">Actual</th>
                <th className="px-3 py-2.5 font-medium text-right">Gap</th>
                <th className="px-3 py-2.5 font-medium text-right">Brier</th>
                <th className="px-5 py-2.5 font-medium text-right">ROI</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800 font-mono tabular-nums">
              {(['VALUE', 'SUPPORTED'] as const).map((laneKey) => {
                const row = scorecard?.lanes[laneKey];
                return (
                  <tr key={laneKey}>
                    <td className="px-5 py-3 font-sans font-semibold text-slate-900 dark:text-white">
                      {laneKey === 'VALUE' ? 'Value (EV_cons ≥ 0)' : 'Supported (slightly below fair price)'}
                    </td>
                    <td className="px-3 py-3 text-right text-slate-700 dark:text-slate-300">
                      {row ? `${row.sampleSize} (${row.wins}–${row.losses})` : '0 (0–0)'}
                    </td>
                    <td className="px-3 py-3 text-right text-slate-500">
                      {row ? row.pendingCount : 0}
                    </td>
                    <td className="px-3 py-3 text-right text-slate-700 dark:text-slate-300">
                      {row?.predictedHitRate !== null && row?.predictedHitRate !== undefined
                        ? formatPercent(row.predictedHitRate)
                        : '—'}
                    </td>
                    <td className="px-3 py-3 text-right text-slate-700 dark:text-slate-300">
                      {row?.actualHitRate !== null && row?.actualHitRate !== undefined
                        ? formatPercent(row.actualHitRate)
                        : '—'}
                    </td>
                    <td className="px-3 py-3 text-right text-slate-700 dark:text-slate-300">
                      {row?.calibrationGap !== null && row?.calibrationGap !== undefined
                        ? `${row.calibrationGap >= 0 ? '+' : ''}${(row.calibrationGap * 100).toFixed(1)}pp`
                        : '—'}
                    </td>
                    <td className="px-3 py-3 text-right text-slate-700 dark:text-slate-300">
                      {row?.brierScore !== null && row?.brierScore !== undefined
                        ? row.brierScore.toFixed(4)
                        : '—'}
                    </td>
                    <td className="px-5 py-3 text-right text-slate-700 dark:text-slate-300">
                      {row?.roi !== null && row?.roi !== undefined
                        ? `${row.roi >= 0 ? '+' : ''}${(row.roi * 100).toFixed(1)}%`
                        : '—'}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        {scorecard && (
          <div className="border-t border-slate-100 px-5 py-2.5 text-[11px] text-slate-500 dark:border-slate-800 dark:text-slate-400 space-y-1">
            <div>
              Auto-disable triggers on Supported after n ≥ {scorecard.thresholds.minSettledForAutoDisable} settled legs if Brier &gt;{' '}
              {scorecard.thresholds.maxBrierScore.toFixed(2)}, ROI &lt; {(scorecard.thresholds.minRoi * 100).toFixed(0)}%, or actual hit rate falls &gt;{' '}
              {(scorecard.thresholds.maxCalibrationGap * 100).toFixed(0)}pp below predicted.
              {(scorecard.lanes.SUPPORTED.excludedUntrackedCount ?? 0) > 0 && (
                <>
                  {' '}Excluded {scorecard.lanes.SUPPORTED.excludedUntrackedCount} leg(s) flagged &ldquo;results tracking not yet available&rdquo;.
                </>
              )}
            </div>
            <div className="font-mono text-slate-600 dark:text-slate-300">
              Evidence progress: {scorecard.lanes.SUPPORTED.sampleSize} / {scorecard.thresholds.minSettledForAutoDisable} settled tracked Supported leg(s)
              {scorecard.lanes.SUPPORTED.sampleSize < scorecard.thresholds.minSettledForAutoDisable
                ? ' — collecting settled results before tuning floors or triggering auto-disable.'
                : ' — minimum sample reached for scorecard evaluation.'}
            </div>
          </div>
        )}
      </section>

      {/* Stage 4.4 Measured Lift & Walk-Forward Blend Status */}
      <section
        data-testid="measured-lift-panel"
        className="overflow-hidden rounded-xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900"
      >
        <div className="border-b border-slate-200 px-5 py-4 dark:border-slate-800">
          <h2 className="text-base font-semibold text-slate-900 dark:text-white">
            Measured Lift &amp; Market-Aware Blend Audit
          </h2>
          <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
            Compares BetPulse-retained picks against all settled picks from each source (hit rate, Brier score, flat-unit ROI). No lift is claimed without positive out-of-sample evidence.
          </p>
        </div>
        {measuredLift && (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 text-[11px] uppercase tracking-wider text-slate-500 dark:bg-slate-800/60 dark:text-slate-400">
                <tr>
                  <th className="px-5 py-2.5 font-medium">Source</th>
                  <th className="px-3 py-2.5 text-right font-medium">All (n)</th>
                  <th className="px-3 py-2.5 text-right font-medium">All Hit / Brier / ROI</th>
                  <th className="px-3 py-2.5 text-right font-medium">Retained (n)</th>
                  <th className="px-3 py-2.5 text-right font-medium">Retained Hit / Brier / ROI</th>
                  <th className="px-5 py-2.5 text-right font-medium">Lift (Hit / Brier / ROI)</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {measuredLift.bySource.map((row) => (
                  <tr key={row.sourceId}>
                    <td className="px-5 py-2.5 font-medium text-slate-900 dark:text-slate-100">
                      {row.sourceId}
                    </td>
                    <td className="px-3 py-2.5 text-right text-slate-600 dark:text-slate-300">
                      {row.allPicks.sampleSize}
                    </td>
                    <td className="px-3 py-2.5 text-right text-slate-600 dark:text-slate-300">
                      {row.allPicks.hitRate !== null ? `${(row.allPicks.hitRate * 100).toFixed(1)}%` : '—'} /{' '}
                      {row.allPicks.brierScore !== null ? row.allPicks.brierScore.toFixed(4) : '—'} /{' '}
                      {row.allPicks.roi !== null ? `${row.allPicks.roi >= 0 ? '+' : ''}${(row.allPicks.roi * 100).toFixed(1)}%` : '—'}
                    </td>
                    <td className="px-3 py-2.5 text-right text-slate-600 dark:text-slate-300">
                      {row.retainedPicks.sampleSize}
                    </td>
                    <td className="px-3 py-2.5 text-right text-slate-600 dark:text-slate-300">
                      {row.retainedPicks.hitRate !== null ? `${(row.retainedPicks.hitRate * 100).toFixed(1)}%` : '—'} /{' '}
                      {row.retainedPicks.brierScore !== null ? row.retainedPicks.brierScore.toFixed(4) : '—'} /{' '}
                      {row.retainedPicks.roi !== null ? `${row.retainedPicks.roi >= 0 ? '+' : ''}${(row.retainedPicks.roi * 100).toFixed(1)}%` : '—'}
                    </td>
                    <td className="px-5 py-2.5 text-right text-slate-700 dark:text-slate-200">
                      {row.hitRateLift !== null ? `${row.hitRateLift >= 0 ? '+' : ''}${(row.hitRateLift * 100).toFixed(1)}pp` : '—'} /{' '}
                      {row.brierLift !== null ? `${row.brierLift >= 0 ? '+' : ''}${row.brierLift.toFixed(4)}` : '—'} /{' '}
                      {row.roiLift !== null ? `${row.roiLift >= 0 ? '+' : ''}${(row.roiLift * 100).toFixed(1)}%` : '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {marketBlends.length > 0 && (
          <div className="border-t border-slate-100 px-5 py-3 text-[11px] text-slate-500 dark:border-slate-800 dark:text-slate-400">
            Walk-forward model/market blend active families:{' '}
            {marketBlends.filter((b) => b.useBlend).length} / {marketBlends.filter((b) => b.deViggedBaselineAvailable).length} closing-odds families beat or matched the de-vigged market (remaining families default to market-based w=0).
          </div>
        )}
      </section>

      {/* Unified History moved above Advanced Tools drawer */}
        </div>
      )}
    </div>
  );
}
