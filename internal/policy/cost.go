package policy

import (
	"math"
	"time"

	"cdt-smart-monitor/internal/domain"
)

// CostProjection holds live cost projection figures for one server.
type CostProjection struct {
	HasProjection        bool
	RunHourlyRate        float64
	StopHourlyRate       float64
	LiveUnbilledUSD      float64
	ProjectedCostUSD     float64
	MonthEndDiskReserve  float64
	ProjectedMonthEndUSD float64
}

func monthElapsedAndRemainingHours(now time.Time, tz string) (elapsed, remaining float64) {
	loc := loadLocation(tz)
	local := now.In(loc)
	y, m, _ := local.Date()
	monthStart := time.Date(y, m, 1, 0, 0, 0, 0, loc)
	monthEnd := time.Date(y, m+1, 1, 0, 0, 0, 0, loc)
	elapsed = math.Max(0, local.Sub(monthStart).Hours())
	remaining = math.Max(0, monthEnd.Sub(local).Hours())
	return elapsed, remaining
}

func isRunningLikeStatus(status string) bool {
	return status == domain.StatusRunning || status == domain.StatusStarting || status == domain.StatusStopping
}

// EffectiveHourlyRates resolves the effective running and stopped hourly rates
// from custom override, live Aliyun pricing APIs, and BSS-calibrated learning.
func EffectiveHourlyRates(s domain.Server, now time.Time, tz string) (runRate, stopRate, monthEndStopRate float64) {
	elapsed, remaining := monthElapsedAndRemainingHours(now, tz)
	avgMonthRate := 0.0
	if elapsed >= 24 && s.BilledCostUSD > 0 {
		avgMonthRate = s.BilledCostUSD / elapsed
	}

	// Resolve stopped (disk/fixed) rate for short-term accrual.
	if s.LearnedStopRate > 0 {
		stopRate = s.LearnedStopRate
	} else if s.StopHourlyRate > 0 {
		stopRate = s.StopHourlyRate
		if elapsed >= 24 && s.BilledCostUSD > 0 && stopRate > avgMonthRate {
			stopRate = avgMonthRate
		}
	}

	// Resolve month-end disk reserve rate conservatively to prevent Day-1 false locks
	// on free-tier/couponed disks while protecting late-month <$0.50 waiver boundaries.
	if s.LearnedStopRate > 0 {
		monthEndStopRate = s.LearnedStopRate
		if elapsed >= 24 && s.BilledCostUSD > 0 && monthEndStopRate > avgMonthRate {
			monthEndStopRate = avgMonthRate
		}
	} else if s.StopHourlyRate > 0 && elapsed >= 48 && s.BilledCostUSD > 0 && remaining <= 168 {
		monthEndStopRate = math.Min(s.StopHourlyRate, avgMonthRate)
	}

	// Resolve running (compute + disk) rate.
	if s.CustomHourlyRate > 0 {
		runRate = s.CustomHourlyRate
	} else if s.RunHourlyRate > 0 && s.LearnedHourlyRate > 0 {
		switch {
		case s.RunHourlyRate > s.LearnedHourlyRate*1.3:
			// Immediate reaction to spot price surges.
			runRate = s.RunHourlyRate
		case s.LearnedHourlyRate > s.RunHourlyRate:
			// Capture extra unquoted account spend (EIP, snapshots, etc.).
			runRate = s.LearnedHourlyRate
		default:
			// Smoothly blend toward real discounted BSS rate while remaining conservative.
			runRate = 0.5*s.RunHourlyRate + 0.5*s.LearnedHourlyRate
		}
	} else if s.RunHourlyRate > 0 {
		runRate = s.RunHourlyRate
	} else if s.LearnedHourlyRate > 0 {
		runRate = s.LearnedHourlyRate
	}

	if runRate > 0 && runRate < stopRate {
		runRate = stopRate
	}
	if s.CustomHourlyRate > 0 && stopRate > runRate {
		stopRate = runRate
	}
	return runRate, stopRate, monthEndStopRate
}

// ProjectServerCost computes the live projected cost and month-end projected cost
// without mutating state, so every 1-minute scheduler tick and UI render is exact.
func ProjectServerCost(s domain.Server, now time.Time, tz string) CostProjection {
	runRate, stopRate, monthEndStopRate := EffectiveHourlyRates(s, now, tz)
	hasProj := runRate > 0 || stopRate > 0 || s.UnbilledCostUSD > 0

	liveUnbilled := math.Max(0, s.UnbilledCostUSD)
	if !s.LastCostAccrualAt.IsZero() && now.After(s.LastCostAccrualAt) {
		dt := now.Sub(s.LastCostAccrualAt).Hours()
		if dt > domain.MaxSingleAccrualHours {
			dt = domain.MaxSingleAccrualHours
		}
		if dt > 0 {
			if isRunningLikeStatus(s.Status) {
				liveUnbilled += runRate * dt
			} else if s.Status == domain.StatusStopped {
				liveUnbilled += stopRate * dt
			}
		}
	}

	_, remaining := monthElapsedAndRemainingHours(now, tz)
	diskReserve := monthEndStopRate * remaining
	projCost := s.BilledCostUSD + liveUnbilled
	projMonthEnd := projCost + diskReserve

	return CostProjection{
		HasProjection:        hasProj,
		RunHourlyRate:        runRate,
		StopHourlyRate:       stopRate,
		LiveUnbilledUSD:      liveUnbilled,
		ProjectedCostUSD:     projCost,
		MonthEndDiskReserve:  diskReserve,
		ProjectedMonthEndUSD: projMonthEnd,
	}
}

// AccrueServerCost commits elapsed runtime/idle cost up to now into the persisted ledger.
// Call this right BEFORE updating s.Status on start/stop transitions or sync observations.
func AccrueServerCost(s *domain.Server, now time.Time, tz string) {
	if s.LastCostAccrualAt.IsZero() {
		s.LastCostAccrualAt = now
		return
	}
	if !now.After(s.LastCostAccrualAt) {
		return
	}
	dt := now.Sub(s.LastCostAccrualAt).Hours()
	if dt > domain.MaxSingleAccrualHours {
		dt = domain.MaxSingleAccrualHours
	}
	runRate, stopRate, _ := EffectiveHourlyRates(*s, now, tz)
	if isRunningLikeStatus(s.Status) {
		s.UnbilledCostUSD = math.Max(0, s.UnbilledCostUSD) + runRate*dt
		s.AccruedRunHours += dt
	} else if s.Status == domain.StatusStopped {
		s.UnbilledCostUSD = math.Max(0, s.UnbilledCostUSD) + stopRate*dt
		s.AccruedStopHours += dt
	}
	s.LastCostAccrualAt = now
}

// ReconcileBilledCost reconciles a fresh BSS BilledCostUSD reading against the water-bucket ledger,
// deducting settled spend from UnbilledCostUSD and auto-calibrating learned hourly rates.
func ReconcileBilledCost(s *domain.Server, newBilled float64, hadBaseline bool, now time.Time) {
	if !hadBaseline {
		s.PrevCostUSD = newBilled
		s.BilledCostUSD = newBilled
		if s.LastCostAccrualAt.IsZero() {
			s.LastCostAccrualAt = now
		}
		return
	}

	oldBilled := s.BilledCostUSD
	s.PrevCostUSD = oldBilled
	s.BilledCostUSD = newBilled

	// Billing cycle rollover (e.g., $0.41 -> $0.00 on the 1st of the month).
	if newBilled < oldBilled-1e-6 {
		s.UnbilledCostUSD = 0
		s.AccruedRunHours = 0
		s.AccruedStopHours = 0
		s.LastCostAccrualAt = now
		s.LastBillChangeAt = now
		return
	}

	delta := newBilled - oldBilled
	if delta <= 1e-6 {
		return
	}

	// Deduct newly billed spend from unbilled water bucket without wiping in-flight lag.
	s.UnbilledCostUSD = math.Max(0, s.UnbilledCostUSD-delta)
	s.LastBillChangeAt = now

	// Auto-learn actual billing rates from observed BSS deltas.
	if s.AccruedRunHours >= 1.0 {
		obsRun := delta / s.AccruedRunHours
		if s.StopHourlyRate > 0 {
			estDisk := s.StopHourlyRate * (s.AccruedRunHours + s.AccruedStopHours)
			if delta > estDisk {
				obsRun = (delta-estDisk)/s.AccruedRunHours + s.StopHourlyRate
			}
		}
		if obsRun > 0 && obsRun < 50 {
			if s.LearnedHourlyRate <= 0 {
				s.LearnedHourlyRate = obsRun
			} else {
				s.LearnedHourlyRate = 0.65*s.LearnedHourlyRate + 0.35*obsRun
			}
		}
		s.AccruedRunHours = 0
		s.AccruedStopHours = 0
	} else if s.AccruedRunHours < 0.05 && s.AccruedStopHours >= 6.0 {
		obsStop := delta / s.AccruedStopHours
		if obsStop > 0 && obsStop < 10 {
			if s.LearnedStopRate <= 0 {
				s.LearnedStopRate = obsStop
			} else {
				s.LearnedStopRate = 0.65*s.LearnedStopRate + 0.35*obsStop
			}
		}
		s.AccruedRunHours = 0
		s.AccruedStopHours = 0
	}
}
