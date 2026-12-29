package policy

import (
	"math"
	"sort"
	"time"

	"cdt-smart-monitor/internal/domain"
)

const (
	balanceHeadroomExp = 1.2
	balanceAxisEpsilon = 0.12
)

// computeDynamicWeights assigns smooth dual-axis load-balancing weights across
// BOTH traffic remaining capacity and cost remaining runnable capacity (accounting
// for fixed disk reserve and marginal hourly burn rate).
//
// Each axis produces a normalized score S = (rem / poolAvgRem) * headroom^1.2, and
// the two axes combine via a pressure-weighted geometric mean W = S_T^wT * S_C^wC:
//   - When cost is tight (or pool runnable hours are close to remaining active hours),
//     cost capacity and remaining runnable hours dominate from Day 1.
//   - When traffic is tight, remaining traffic capacity dominates.
//   - When either axis approaches cutoff on a node, its geometric weight drops cleanly
//     toward zero so that node rests as a standby instead of burning into a lock.
func computeDynamicWeights(eligible []domain.Server, evals map[int64]ServerEval, pool domain.PoolConfig, now time.Time) ([]float64, float64) {
	n := len(eligible)
	weights := make([]float64, n)
	if n == 0 {
		return weights, 0
	}

	allHaveRate := true
	sameSite := true
	firstSite := eligible[0].Site
	avgRemT := 0.0
	for _, s := range eligible {
		ev := evals[s.ID]
		avgRemT += ev.RemainingTrafficGB
		if ev.MarginalHourlyRate <= 0 {
			allHaveRate = false
		}
		if s.Site != firstSite {
			sameSite = false
		}
	}
	avgRemT /= float64(n)

	costUnits := make([]float64, n)
	avgCostU := 0.0
	poolCostHours := 0.0
	pT := 0.0
	pC := 0.0
	for i, s := range eligible {
		ev := evals[s.ID]
		switch {
		case allHaveRate:
			costUnits[i] = ev.RemainingCostHours
			poolCostHours += ev.RemainingCostHours
		case sameSite:
			costUnits[i] = ev.RemainingRunnableCost
		default:
			costUnits[i] = ev.CostHeadroom
		}
		avgCostU += costUnits[i]
		if tPress := 1.0 - ev.TrafficHeadroom; tPress > pT {
			pT = tPress
		}
		if cPress := 1.0 - ev.CostHeadroom; cPress > pC {
			pC = cPress
		}
	}
	avgCostU /= float64(n)

	// Detect structural cost tightness from Day 1 by comparing remaining active hours
	// in the month against the pool's total remaining runnable hours.
	if allHaveRate {
		_, remMonthHours := monthElapsedAndRemainingHours(now, pool.Timezone)
		activeHoursPerDay := float64(WindowDurationHours(pool.ActiveStartHour, pool.ActiveEndHour))
		activeRemHours := remMonthHours * (activeHoursPerDay / 24.0)
		if activeRemHours > 0 {
			pCCap := clamp01(activeRemHours / math.Max(1.0, poolCostHours))
			if pCCap > pC {
				pC = pCCap
			}
		}
	}

	denom := pT + pC + 2*balanceAxisEpsilon
	wT := (pT + balanceAxisEpsilon) / denom
	wC := (pC + balanceAxisEpsilon) / denom

	total := 0.0
	for i, s := range eligible {
		ev := evals[s.ID]
		tNorm := 1.0
		if avgRemT > 0 {
			tNorm = ev.RemainingTrafficGB / avgRemT
		}
		sT := math.Max(0.001, tNorm*math.Pow(math.Max(0.02, ev.TrafficHeadroom), balanceHeadroomExp))

		cNorm := 1.0
		if avgCostU > 0 {
			cNorm = costUnits[i] / avgCostU
		}
		sC := math.Max(0.001, cNorm*math.Pow(math.Max(0.02, ev.CostHeadroom), balanceHeadroomExp))

		w := math.Pow(sT, wT) * math.Pow(sC, wC)
		// Only penalize active consecutive keep-alive failures (>= 2) within cooldown window.
		fails := EffectiveKeepAliveFails(s, now)
		if fails >= domain.MaxKeepAliveFailures {
			w = 0.001
		} else if fails >= 2 {
			w *= 0.35
		}
		weights[i] = w
		ev.DynamicWeight = w
		evals[s.ID] = ev
		total += w
	}
	return weights, total
}

// allocateWeightedHours distributes totalHours across N servers proportionally to weights
// using the Largest Remainder (Hamilton) method for exact integer sums and minimal rounding error.
func allocateWeightedHours(totalHours int, weights []float64, totalWeight float64) []int {
	n := len(weights)
	quotas := make([]int, n)
	if n == 0 || totalHours <= 0 {
		return quotas
	}
	if totalWeight <= 0 {
		for i := 0; i < totalHours; i++ {
			quotas[i%n]++
		}
		return quotas
	}

	type remEntry struct {
		idx int
		rem float64
		w   float64
	}
	rems := make([]remEntry, n)
	assigned := 0
	for i, w := range weights {
		exact := float64(totalHours) * (w / totalWeight)
		q := int(math.Floor(exact))
		quotas[i] = q
		assigned += q
		rems[i] = remEntry{idx: i, rem: exact - float64(q), w: w}
	}
	sort.SliceStable(rems, func(i, j int) bool {
		if math.Abs(rems[i].rem-rems[j].rem) > 1e-9 {
			return rems[i].rem > rems[j].rem
		}
		return rems[i].w > rems[j].w
	})
	for i := 0; assigned < totalHours && i < n; i++ {
		quotas[rems[i].idx]++
		assigned++
	}
	return quotas
}

// assignWindowContiguous lays out server hour quotas in contiguous blocks rotated by dayOffset
// so each day shifts prime hours fairly while minimizing ECS stop/start transitions.
func assignWindowContiguous(hours []int, eligible []domain.Server, quotas []int, dayOffset int, assign map[int]int64) {
	n := len(eligible)
	if n == 0 || len(hours) == 0 {
		return
	}
	pos := 0
	for step := 0; step < n && pos < len(hours); step++ {
		idx := (step + dayOffset) % n
		q := quotas[idx]
		for k := 0; k < q && pos < len(hours); k++ {
			assign[hours[pos]] = eligible[idx].ID
			pos++
		}
	}
}

// assignWindowInterleaved distributes normal hours in smooth 2-hour weighted chunks for StrategyContinuousRoundRobin.
func assignWindowInterleaved(hours []int, eligible []domain.Server, quotas []int, dayOffset int, assign map[int]int64) {
	n := len(eligible)
	if n == 0 || len(hours) == 0 {
		return
	}
	rem := make([]int, n)
	copy(rem, quotas)
	chunk := 2
	if len(hours) < n*2 {
		chunk = 1
	}
	pos := 0
	for pos < len(hours) {
		progressed := false
		for step := 0; step < n && pos < len(hours); step++ {
			idx := (step + dayOffset) % n
			if rem[idx] <= 0 {
				continue
			}
			take := chunk
			if rem[idx] < take {
				take = rem[idx]
			}
			for k := 0; k < take && pos < len(hours); k++ {
				assign[hours[pos]] = eligible[idx].ID
				rem[idx]--
				pos++
				progressed = true
			}
		}
		if !progressed {
			break
		}
	}
}

func pickBest(eligible []domain.Server, evals map[int64]ServerEval, strategy domain.RotationStrategy, excludeID int64) domain.Server {
	cands := make([]domain.Server, 0, len(eligible))
	for _, s := range eligible {
		if excludeID != 0 && s.ID == excludeID {
			continue
		}
		cands = append(cands, s)
	}
	if len(cands) == 0 {
		cands = eligible
	}
	sort.SliceStable(cands, func(i, j int) bool {
		a, b := cands[i], cands[j]
		if strategy == domain.StrategyExhaustSequential {
			if a.Priority != b.Priority {
				return a.Priority < b.Priority
			}
			return a.ID < b.ID
		}
		wa := evals[a.ID].DynamicWeight
		wb := evals[b.ID].DynamicWeight
		if math.Abs(wa-wb) > 1e-9 {
			return wa > wb
		}
		ha := evals[a.ID].CompositeHeadroom
		hb := evals[b.ID].CompositeHeadroom
		if math.Abs(ha-hb) > 1e-9 {
			return ha > hb
		}
		if !a.LastActiveAt.Equal(b.LastActiveAt) {
			return a.LastActiveAt.Before(b.LastActiveAt)
		}
		return a.Priority < b.Priority
	})
	return cands[0]
}
