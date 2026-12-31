package policy

import (
	"testing"
	"time"

	"cdt-smart-monitor/internal/domain"
)

func TestInternal30GBAnd005Buffers(t *testing.T) {
	now := time.Now()
	s := domain.Server{ID: 1, Name: "SG-1", InPool: true, KeepAlive: true, MaxTrafficGB: 200, MaxCostUSD: 0.50, UsedTrafficGB: 170.5, BilledCostUSD: 0.10}
	ev := EvaluateServer(s, now)
	if !ev.ShouldCutoff || ev.CutoffReason != "traffic_cutoff" {
		t.Fatalf("expected 170GB internal traffic cutoff, got %+v", ev)
	}
}

func TestRefreshDeltaPriority(t *testing.T) {
	s := domain.Server{ID: 1, UsedTrafficGB: 95, PrevTrafficGB: 60, BilledCostUSD: 0.12, PrevCostUSD: 0.10}
	if ok, _ := CheckRefreshDelta(s, false, 0, 60); !ok {
		t.Fatalf("expected non-peak 35GB delta to trigger switch")
	}
	if ok, r := CheckRefreshDelta(s, true, 40, 60); ok {
		t.Fatalf("expected peak burst cap to override global 30GB delta, got switch: %s", r)
	}
	s.BilledCostUSD = 0.16
	if ok, _ := CheckRefreshDelta(s, true, 40, 60); !ok {
		t.Fatalf("expected >$0.05 cost delta to trigger switch")
	}
}

func TestTwoMachinePeakAutoSplit(t *testing.T) {
	loc, _ := time.LoadLocation("Asia/Shanghai")
	now := time.Date(2026, 11, 20, 21, 0, 0, 0, loc)
	pool := domain.PoolConfig{
		Enabled:               true,
		Timezone:              "Asia/Shanghai",
		ActiveStartHour:       8,
		ActiveEndHour:         24,
		PeakStartHour:         18,
		PeakEndHour:           24,
		PeakMaxSliceGB:        35,
		Strategy:              domain.StrategySmartHybrid,
		StopMode:              domain.StopModeStopCharging,
		MakeBeforeBreak:       true,
		CurrentServerID:       1,
		CurrentSliceStartedAt: now.Add(-180 * time.Minute),
	}
	servers := []domain.Server{
		{ID: 1, Name: "SG-1", InPool: true, KeepAlive: true, Status: domain.StatusRunning, MaxTrafficGB: 200, MaxCostUSD: 0.50, UsedTrafficGB: 20, PrevTrafficGB: 20},
		{ID: 2, Name: "JP-2", InPool: true, KeepAlive: true, Status: domain.StatusStopped, MaxTrafficGB: 200, MaxCostUSD: 0.50, UsedTrafficGB: 10, PrevTrafficGB: 10},
	}
	dec := EvaluatePool(pool, servers, now)
	if dec.AutoPeakSliceMins != 180 || dec.TargetServerID != 2 {
		t.Fatalf("expected 180m slice and handoff to #2, got %+v", dec)
	}
}

func TestSpotKeepAliveAndFailover(t *testing.T) {
	loc, _ := time.LoadLocation("Asia/Shanghai")
	now := time.Date(2026, 11, 20, 15, 0, 0, 0, loc)
	pool := domain.PoolConfig{
		Enabled:               true,
		Timezone:              "Asia/Shanghai",
		ActiveStartHour:       8,
		ActiveEndHour:         24,
		PeakStartHour:         18,
		PeakEndHour:           24,
		Strategy:              domain.StrategySmartHybrid,
		StopMode:              domain.StopModeStopCharging,
		CurrentServerID:       1,
		CurrentSliceStartedAt: now.Add(-10 * time.Minute),
	}
	// Preempted duty machine -> should restart via keep-alive
	servers := []domain.Server{
		{ID: 1, Name: "HK-1", InPool: true, KeepAlive: true, KeepAliveFails: 1, Status: domain.StatusStopped, MaxTrafficGB: 200, MaxCostUSD: 0.50},
		{ID: 2, Name: "SG-2", InPool: true, KeepAlive: true, KeepAliveFails: 0, Status: domain.StatusStopped, MaxTrafficGB: 200, MaxCostUSD: 0.50},
	}
	dec1 := EvaluatePool(pool, servers, now)
	if dec1.TargetServerID != 1 || len(dec1.Actions) != 1 || dec1.Actions[0].Type != "start" {
		t.Fatalf("expected keep-alive restart of #1, got %+v", dec1)
	}

	// After 3 consecutive keep-alive failures -> auto failover to #2
	servers[0].KeepAliveFails = 3
	dec2 := EvaluatePool(pool, servers, now)
	if dec2.TargetServerID != 2 {
		t.Fatalf("expected failover to #2 after 3 keep-alive fails, got %+v", dec2)
	}
}

func TestDynamicPeakRebalance(t *testing.T) {
	loc, _ := time.LoadLocation("Asia/Shanghai")
	now := time.Date(2026, 11, 20, 22, 0, 0, 0, loc) // Even day (20), 2nd peak slot
	pool := domain.PoolConfig{
		Enabled:         true,
		Timezone:        "Asia/Shanghai",
		ActiveStartHour: 8,
		ActiveEndHour:   24,
		PeakStartHour:   18,
		PeakEndHour:     24,
		Strategy:        domain.StrategySmartHybrid,
		StopMode:        domain.StopModeStopCharging,
		CurrentServerID: 2,
	}
	// hk2 has burned 130GB (low headroom) while hk only burned 10GB (gap > 20%) -> hk must take over!
	servers := []domain.Server{
		{ID: 1, Name: "hk", InPool: true, Priority: 10, Status: domain.StatusStopped, MaxTrafficGB: 200, MaxCostUSD: 0.50, UsedTrafficGB: 10, PrevTrafficGB: 10},
		{ID: 2, Name: "hk2", InPool: true, Priority: 20, Status: domain.StatusRunning, MaxTrafficGB: 200, MaxCostUSD: 0.50, UsedTrafficGB: 130, PrevTrafficGB: 130},
	}
	dec := EvaluatePool(pool, servers, now)
	if dec.TargetServerID != 1 {
		t.Fatalf("expected hk (#1) to take over due to >20%% headroom gap, got target #%d", dec.TargetServerID)
	}
}

func TestPeakBurstCapNoPingPong(t *testing.T) {
	loc, _ := time.LoadLocation("Asia/Shanghai")
	now := time.Date(2026, 11, 20, 19, 0, 0, 0, loc) // Even day (20), 1st peak slot -> #1 is scheduled
	pool := domain.PoolConfig{
		Enabled:                    true,
		Timezone:                   "Asia/Shanghai",
		ActiveStartHour:            8,
		ActiveEndHour:              24,
		PeakStartHour:              18,
		PeakEndHour:                24,
		PeakMaxSliceGB:             35,
		Strategy:                   domain.StrategySmartHybrid,
		StopMode:                   domain.StopModeStopCharging,
		MakeBeforeBreak:            true,
		CurrentServerID:            1,
		CurrentSliceStartedAt:      now.Add(-60 * time.Minute),
		CurrentSliceStartTrafficGB: 10,
	}
	// #1 hits 35GB peak burst cap (10 -> 46GB)
	servers := []domain.Server{
		{ID: 1, Name: "hk", InPool: true, Priority: 10, Status: domain.StatusRunning, MaxTrafficGB: 200, MaxCostUSD: 0.50, UsedTrafficGB: 46, PrevTrafficGB: 44},
		{ID: 2, Name: "hk2", InPool: true, Priority: 20, Status: domain.StatusStopped, MaxTrafficGB: 200, MaxCostUSD: 0.50, UsedTrafficGB: 40, PrevTrafficGB: 40},
	}
	dec1 := EvaluatePool(pool, servers, now)
	if dec1.TargetServerID != 2 || !dec1.ResetSliceTracking {
		t.Fatalf("expected burst-cap handoff to #2, got %+v", dec1)
	}
	if !dec1.PeakOverrideUntil.After(now) {
		t.Fatalf("expected PeakOverrideUntil to be set in future, got %v", dec1.PeakOverrideUntil)
	}

	// 1 minute later: #2 is now duty and running; must NOT bounce back to #1 within same slot
	pool.CurrentServerID = 2
	pool.CurrentSliceStartedAt = now
	pool.CurrentSliceStartTrafficGB = 40
	pool.PeakOverrideUntil = dec1.PeakOverrideUntil
	servers[0].Status = domain.StatusStopped
	servers[1].Status = domain.StatusRunning
	dec2 := EvaluatePool(pool, servers, now.Add(1*time.Minute))
	if dec2.TargetServerID != 2 {
		t.Fatalf("expected #2 to stay on duty without ping-ponging to #1, got %+v", dec2)
	}
}

func TestExpiredLockCanReLock(t *testing.T) {
	loc, _ := time.LoadLocation("Asia/Shanghai")
	now := time.Date(2026, 12, 5, 12, 0, 0, 0, loc)
	expired := time.Date(2026, 12, 1, 0, 5, 0, 0, loc).Format(time.RFC3339)

	pool := domain.PoolConfig{
		Enabled:         true,
		Timezone:        "Asia/Shanghai",
		ActiveStartHour: 8,
		ActiveEndHour:   24,
		PeakStartHour:   18,
		PeakEndHour:     24,
		Strategy:        domain.StrategySmartHybrid,
	}
	// Server still has stale expired LockedUntil from previous cycle, and now hits traffic cutoff again
	servers := []domain.Server{
		{ID: 1, Name: "hk", InPool: true, Status: domain.StatusRunning, MaxTrafficGB: 200, MaxCostUSD: 0.50, UsedTrafficGB: 175, LockedUntil: expired, LockReason: "cost_cutoff"},
	}
	dec := EvaluatePool(pool, servers, now)
	foundLock := false
	for _, a := range dec.Actions {
		if a.Type == "lock" && a.ServerID == 1 && a.Reason == "traffic_cutoff" {
			foundLock = true
		}
	}
	if !foundLock {
		t.Fatalf("expected expired lock to be replaced by fresh traffic_cutoff lock, got actions: %+v", dec.Actions)
	}
}

func TestWeightedDynamicLoadBalancing(t *testing.T) {
	loc, _ := time.LoadLocation("Asia/Shanghai")
	now := time.Date(2026, 11, 20, 19, 0, 0, 0, loc)
	pool := domain.PoolConfig{
		Enabled:         true,
		Timezone:        "Asia/Shanghai",
		ActiveStartHour: 8,
		ActiveEndHour:   24,
		PeakStartHour:   18,
		PeakEndHour:     24,
		Strategy:        domain.StrategySmartHybrid,
	}

	// Moderate imbalance (~18% gap): hk1 has ~90% headroom, hk2 has ~72% headroom
	// Smooth weighted allocation should give hk1 4 peak hours and hk2 2 peak hours (smooth rebalancing, no cliff starvation)
	servers := []domain.Server{
		{ID: 1, Name: "hk1", InPool: true, Priority: 10, MaxTrafficGB: 200, MaxCostUSD: 0.50, UsedTrafficGB: 17},
		{ID: 2, Name: "hk2", InPool: true, Priority: 20, MaxTrafficGB: 200, MaxCostUSD: 0.50, UsedTrafficGB: 48},
	}
	sched := BuildDailySchedule(pool, servers, now)
	if len(sched.ServerPlans) != 2 {
		t.Fatalf("expected 2 server plans, got %d", len(sched.ServerPlans))
	}
	if sched.ServerPlans[0].PeakHours <= sched.ServerPlans[1].PeakHours {
		t.Fatalf("expected healthier hk1 to get more peak hours than hk2, got hk1=%d hk2=%d", sched.ServerPlans[0].PeakHours, sched.ServerPlans[1].PeakHours)
	}
	if sched.ServerPlans[1].PeakHours == 0 {
		t.Fatalf("expected moderate imbalance not to starve hk2 completely, got hk2 peak=%d", sched.ServerPlans[1].PeakHours)
	}
	if sched.ServerPlans[0].ScheduledHours+sched.ServerPlans[1].ScheduledHours != 16 {
		t.Fatalf("expected 16 active hours total, got %d", sched.ServerPlans[0].ScheduledHours+sched.ServerPlans[1].ScheduledHours)
	}
	if sched.BalanceScore <= 0 || sched.BalanceScore >= 100 {
		t.Fatalf("expected realistic balance score between 1 and 99, got %d", sched.BalanceScore)
	}
}

func TestManualSelectionAndAutoRevert(t *testing.T) {
	loc, _ := time.LoadLocation("Asia/Shanghai")
	now := time.Date(2026, 11, 20, 19, 15, 0, 0, loc)
	servers := []domain.Server{
		{ID: 1, Name: "hk1", InPool: true, Priority: 10, Status: domain.StatusRunning, MaxTrafficGB: 200, MaxCostUSD: 0.50, UsedTrafficGB: 10, PrevTrafficGB: 10},
		{ID: 2, Name: "hk2", InPool: true, Priority: 20, Status: domain.StatusStopped, MaxTrafficGB: 200, MaxCostUSD: 0.50, UsedTrafficGB: 15, PrevTrafficGB: 15},
	}
	pool := domain.PoolConfig{
		Enabled:                 true,
		Timezone:                "Asia/Shanghai",
		ActiveStartHour:         8,
		ActiveEndHour:           24,
		PeakStartHour:           18,
		PeakEndHour:             24,
		Strategy:                domain.StrategySmartHybrid,
		StopMode:                domain.StopModeStopCharging,
		MakeBeforeBreak:         true,
		CurrentServerID:         1,
		ManualServerID:          2,
		ManualSelectedAt:        now,
		ManualAutoRevertMode:    domain.ManualRevertNextSlot,
		ManualAutoRevertMinutes: 120,
	}

	// Verify next_slot computes 21:00 (when balanced 3h peak slot changes from hk1 to hk2)
	until := ComputeManualUntil(pool, servers, now, domain.ManualRevertNextSlot, 120)
	if until.In(loc).Hour() != 21 || until.In(loc).Minute() != 0 {
		t.Fatalf("expected next_slot revert at 21:00, got %v", until.In(loc))
	}
	pool.ManualUntil = until

	// 1. While manual pin is active (19:30 < 21:00), hk2 must be targeted even though auto schedule assigns hk1
	dec1 := EvaluatePool(pool, servers, now.Add(15*time.Minute))
	if dec1.ScheduleMode != "manual_live" || dec1.TargetServerID != 2 || dec1.ClearManualSelection {
		t.Fatalf("expected manual_live targeting #2, got %+v", dec1)
	}

	// 2. Once ManualUntil passes (21:00), ClearManualSelection must fire to auto-revert to smart scheduling
	dec2 := EvaluatePool(pool, servers, until)
	if !dec2.ClearManualSelection {
		t.Fatalf("expected auto-revert ClearManualSelection at ManualUntil, got %+v", dec2)
	}

	// 3. Safety cutoff ALWAYS overrides manual pin
	servers[1].UsedTrafficGB = 175
	servers[1].Status = domain.StatusRunning
	dec3 := EvaluatePool(pool, servers, now.Add(20*time.Minute))
	if !dec3.ClearManualSelection || dec3.TargetServerID != 1 {
		t.Fatalf("expected safety cutoff to override manual pin #2 and fall back to #1, got %+v", dec3)
	}
}

func TestHourlyManualScheduleOverridesAndDailyReset(t *testing.T) {
	loc, _ := time.LoadLocation("Asia/Shanghai")
	now := time.Date(2026, 11, 20, 19, 10, 0, 0, loc)
	servers := []domain.Server{
		{ID: 1, Name: "hk1", InPool: true, Priority: 10, Status: domain.StatusRunning, MaxTrafficGB: 200, MaxCostUSD: 0.50, UsedTrafficGB: 10, PrevTrafficGB: 10},
		{ID: 2, Name: "hk2", InPool: true, Priority: 20, Status: domain.StatusStopped, MaxTrafficGB: 200, MaxCostUSD: 0.50, UsedTrafficGB: 10, PrevTrafficGB: 10},
	}
	pool := domain.PoolConfig{
		Enabled:                       true,
		Timezone:                      "Asia/Shanghai",
		ActiveStartHour:               8,
		ActiveEndHour:                 24,
		PeakStartHour:                 18,
		PeakEndHour:                   24,
		Strategy:                      domain.StrategySmartHybrid,
		StopMode:                      domain.StopModeStopCharging,
		CurrentServerID:               1,
		ManualScheduleDate:            "2026-11-20",
		ManualHourlyOverrides:         map[int]int64{19: 2, 20: domain.ManualSlotForceIdle},
		ManualOverridesAutoResetDaily: true,
	}

	// Hour 19 overridden to #2
	dec19 := EvaluatePool(pool, servers, now)
	if dec19.ScheduleMode != "manual_slot" || dec19.TargetServerID != 2 {
		t.Fatalf("expected manual_slot override #2 at 19:00, got %+v", dec19)
	}

	// Hour 20 overridden to force idle (-1)
	dec20 := EvaluatePool(pool, servers, time.Date(2026, 11, 20, 20, 10, 0, 0, loc))
	if dec20.ScheduleMode != "manual_slot" || dec20.Phase != "idle" || dec20.TargetServerID != 0 {
		t.Fatalf("expected forced idle at 20:00, got %+v", dec20)
	}

	// Next day (2026-11-21 19:10): daily auto-reset clears yesterday's overrides
	decNextDay := EvaluatePool(pool, servers, time.Date(2026, 11, 21, 19, 10, 0, 0, loc))
	if !decNextDay.ResetExpiredOverrides || decNextDay.ScheduleMode != "auto" {
		t.Fatalf("expected expired hourly overrides to auto-reset next day, got %+v", decNextDay)
	}
}

func TestCheckRefreshDeltaMonthRollover(t *testing.T) {
	// Previous month sliceStartTrafficGB was 120GB; after monthly reset UsedTrafficGB is 36GB (>= 35GB cap)
	s := domain.Server{ID: 1, UsedTrafficGB: 36, PrevTrafficGB: 34, BilledCostUSD: 0.01, PrevCostUSD: 0.01}
	if ok, _ := CheckRefreshDelta(s, true, 35, 120); !ok {
		t.Fatalf("expected month-rollover sliceUsed (36GB >= 35GB) to trigger switch instead of going negative")
	}
	// Below cap after rollover should NOT trigger
	s.UsedTrafficGB = 10
	s.PrevTrafficGB = 8
	if ok, reason := CheckRefreshDelta(s, true, 35, 120); ok {
		t.Fatalf("expected 10GB after rollover not to trigger 35GB slice cap, got: %s", reason)
	}
}

func TestBuildDailyScheduleManualIdleAndExpired(t *testing.T) {
	loc, _ := time.LoadLocation("Asia/Shanghai")
	now := time.Date(2026, 11, 20, 3, 15, 0, 0, loc) // Idle hour (active window is 8..24)
	servers := []domain.Server{
		{ID: 1, Name: "hk1", InPool: true, Priority: 10, MaxTrafficGB: 200, MaxCostUSD: 0.50},
		{ID: 2, Name: "hk2", InPool: true, Priority: 20, MaxTrafficGB: 200, MaxCostUSD: 0.50},
	}
	pool := domain.PoolConfig{
		Enabled:         true,
		Timezone:        "Asia/Shanghai",
		ActiveStartHour: 8,
		ActiveEndHour:   24,
		PeakStartHour:   18,
		PeakEndHour:     24,
		Strategy:        domain.StrategySmartHybrid,
		ManualServerID:  1,
		ManualUntil:     now.Add(1 * time.Hour),
	}

	// Active manual_live override during idle hour must mark phase="manual" and report ManualServerID=1
	schedActive := BuildDailySchedule(pool, servers, now)
	if schedActive.ManualServerID != 1 || schedActive.Mode != "manual_live" {
		t.Fatalf("expected active manual_live for #1, got mode=%s manual_id=%d", schedActive.Mode, schedActive.ManualServerID)
	}
	if schedActive.Hours[3].Phase != "manual" || schedActive.Hours[3].Source != "manual_live" || schedActive.Hours[3].ServerID != 1 {
		t.Fatalf("expected idle hour overridden by manual_live to have phase=manual, got %+v", schedActive.Hours[3])
	}

	// Expired ManualUntil must zero ManualServerID in schedule output and restore phase="idle"
	pool.ManualUntil = now.Add(-1 * time.Minute)
	schedExpired := BuildDailySchedule(pool, servers, now)
	if schedExpired.ManualServerID != 0 || schedExpired.Mode != "auto" {
		t.Fatalf("expected expired ManualUntil to zero ManualServerID and return auto mode, got mode=%s manual_id=%d", schedExpired.Mode, schedExpired.ManualServerID)
	}
	if schedExpired.Hours[3].Phase != "idle" || schedExpired.Hours[3].ServerID != 0 {
		t.Fatalf("expected idle hour after manual expiration, got %+v", schedExpired.Hours[3])
	}
}

func TestComputeManualUntilMidnightCrossNextDayOffset(t *testing.T) {
	loc, _ := time.LoadLocation("Asia/Shanghai")
	// Peak wraps midnight: 22:00..02:00 (hours 22, 23, 0, 1).
	// On day 20 (dayOffset=0): 22-23=#1, 00-01=#2.
	// On day 21 (dayOffset=1): 22-23=#2, 00-01=#1.
	// At 2026-11-20 23:15 (#1 peak), tomorrow's 00:00 and 01:00 are ALSO #1 peak, so next slot change is 2026-11-21 02:00.
	now := time.Date(2026, 11, 20, 23, 15, 0, 0, loc)
	servers := []domain.Server{
		{ID: 1, Name: "hk1", InPool: true, Priority: 10, MaxTrafficGB: 200, MaxCostUSD: 0.50},
		{ID: 2, Name: "hk2", InPool: true, Priority: 20, MaxTrafficGB: 200, MaxCostUSD: 0.50},
	}
	pool := domain.PoolConfig{
		Enabled:         true,
		Timezone:        "Asia/Shanghai",
		ActiveStartHour: 0,
		ActiveEndHour:   24,
		PeakStartHour:   22,
		PeakEndHour:     2,
		Strategy:        domain.StrategySmartHybrid,
	}

	until := ComputeManualUntil(pool, servers, now, domain.ManualRevertNextSlot, 120)
	want := time.Date(2026, 11, 21, 2, 0, 0, 0, loc)
	if !until.Equal(want) {
		t.Fatalf("expected next_slot across midnight to evaluate next day's dayOffset and revert at %v, got %v", want, until.In(loc))
	}
}

func TestProjectedCostWaterBucketAndCutoff(t *testing.T) {
	loc, _ := time.LoadLocation("Asia/Shanghai")
	t0 := time.Date(2026, 12, 26, 10, 0, 0, 0, loc)
	s := domain.Server{
		ID:                1,
		Name:              "hk",
		InPool:            true,
		Status:            domain.StatusRunning,
		MaxTrafficGB:      200,
		MaxCostUSD:        0.50,
		BilledCostUSD:     0.44,
		PrevCostUSD:       0.44,
		RunHourlyRate:     0.02,
		LastCostAccrualAt: t0,
	}

	// 1.5h later, BSS still lagged at $0.44; live projected = $0.44 + $0.03 = $0.47 (< $0.48 effective cap).
	ev1 := EvaluateServerInTZ(s, t0.Add(90*time.Minute), "Asia/Shanghai")
	if ev1.ShouldCutoff {
		t.Fatalf("expected no cutoff at $0.47 projected (< $0.48), got %+v", ev1)
	}
	if ev1.ProjectedCostUSD < 0.469 || ev1.ProjectedCostUSD > 0.471 {
		t.Fatalf("expected projected cost 0.47, got %.4f", ev1.ProjectedCostUSD)
	}

	// 2.0h later, BSS STILL lagged at $0.44; live projected = $0.48 >= $0.48 -> preemptive projected_cost_cutoff!
	ev2 := EvaluateServerInTZ(s, t0.Add(120*time.Minute), "Asia/Shanghai")
	if !ev2.ShouldCutoff || ev2.CutoffReason != domain.LockReasonProjectedCost {
		t.Fatalf("expected projected_cost_cutoff at $0.48 projected, got %+v", ev2)
	}

	// Water-bucket deduction: after 2h running ($0.04 unbilled), BSS settles 1h (+$0.02 -> $0.46).
	// Remaining unbilled must be $0.02 (NOT zeroed!), so projected remains $0.48!
	t2 := t0.Add(120 * time.Minute)
	AccrueServerCost(&s, t2, "Asia/Shanghai")
	ReconcileBilledCost(&s, 0.46, true, t2)
	if s.UnbilledCostUSD < 0.019 || s.UnbilledCostUSD > 0.021 {
		t.Fatalf("expected remaining unbilled 0.02 after $0.02 BSS settlement, got %.4f", s.UnbilledCostUSD)
	}
	proj := ProjectServerCost(s, t2, "Asia/Shanghai")
	if proj.ProjectedCostUSD < 0.479 || proj.ProjectedCostUSD > 0.481 {
		t.Fatalf("expected smooth projected total 0.48, got %.4f", proj.ProjectedCostUSD)
	}

	// Month rollover ($0.46 -> $0.00) must reset unbilled ledger.
	ReconcileBilledCost(&s, 0.00, true, t2.Add(time.Hour))
	if s.UnbilledCostUSD != 0 {
		t.Fatalf("expected unbilled reset to 0 on billing cycle rollover, got %.4f", s.UnbilledCostUSD)
	}
}

func TestMonthEndDiskReserveSafeOnDay1AndProtectsLateMonth(t *testing.T) {
	loc, _ := time.LoadLocation("Asia/Shanghai")
	// Day 1 (740h left): high list disk price must NOT cause false Day-1 lock.
	day1 := time.Date(2026, 12, 1, 4, 0, 0, 0, loc)
	s := domain.Server{
		ID:                1,
		Name:              "hk",
		InPool:            true,
		Status:            domain.StatusRunning,
		MaxTrafficGB:      200,
		MaxCostUSD:        0.50,
		BilledCostUSD:     0.01,
		RunHourlyRate:     0.002,
		StopHourlyRate:    0.001,
		LastCostAccrualAt: day1,
	}
	evDay1 := EvaluateServerInTZ(s, day1, "Asia/Shanghai")
	if evDay1.ShouldCutoff {
		t.Fatalf("Day 1 must never false-lock on uncalibrated disk list price, got %+v", evDay1)
	}

	// Late month (Dec 27, ~100h left): Billed $0.46 + 100h * $0.00025 disk reserve = $0.485 >= $0.48 -> preemptive cutoff!
	late := time.Date(2026, 12, 27, 20, 0, 0, 0, loc)
	s.BilledCostUSD = 0.46
	s.StopHourlyRate = 0.00025
	s.LastCostAccrualAt = late
	evLate := EvaluateServerInTZ(s, late, "Asia/Shanghai")
	if !evLate.ShouldCutoff || evLate.CutoffReason != domain.LockReasonProjectedCost {
		t.Fatalf("expected late-month disk reserve to trigger projected_cost_cutoff, got %+v", evLate)
	}
}

func TestKeepAliveFailCooldownAutoRecovery(t *testing.T) {
	loc, _ := time.LoadLocation("Asia/Shanghai")
	failAt := time.Date(2026, 12, 19, 22, 0, 0, 0, loc)
	s := domain.Server{
		ID:                  1,
		Name:                "hk",
		InPool:              true,
		KeepAlive:           true,
		KeepAliveFails:      3,
		LastKeepAliveFailAt: failAt,
		Status:              domain.StatusStopped,
		MaxTrafficGB:        200,
		MaxCostUSD:          0.50,
	}

	// 30 minutes after failure: still in cooldown (fails == 3).
	if got := EffectiveKeepAliveFails(s, failAt.Add(30*time.Minute)); got != 3 {
		t.Fatalf("expected 3 fails during cooldown, got %d", got)
	}
	// 2 hours later: cooldown expired -> auto-recovers to 0 so hk is never deadlocked for days!
	if got := EffectiveKeepAliveFails(s, failAt.Add(domain.KeepAliveFailCooldown)); got != 0 {
		t.Fatalf("expected 0 fails after cooldown expiry, got %d", got)
	}
}

func TestProjectedLockUpgradesToRealizedLock(t *testing.T) {
	loc, _ := time.LoadLocation("Asia/Shanghai")
	now := time.Date(2026, 12, 26, 15, 0, 0, 0, loc)
	pool := domain.PoolConfig{
		Enabled:         true,
		Timezone:        "Asia/Shanghai",
		ActiveStartHour: 8,
		ActiveEndHour:   24,
		PeakStartHour:   18,
		PeakEndHour:     24,
		Strategy:        domain.StrategySmartHybrid,
	}
	servers := []domain.Server{
		{
			ID:                1,
			Name:              "hk",
			InPool:            true,
			Status:            domain.StatusStopped,
			MaxTrafficGB:      200,
			MaxCostUSD:        0.50,
			BilledCostUSD:     0.48,
			RunHourlyRate:     0.002,
			LastCostAccrualAt: now,
			LockedUntil:       now.Add(2 * time.Hour).Format(time.RFC3339),
			LockReason:        domain.LockReasonProjectedCost,
		},
	}
	dec := EvaluatePool(pool, servers, now)
	upgraded := false
	for _, a := range dec.Actions {
		if a.Type == "lock" && a.ServerID == 1 && a.Reason == domain.LockReasonCost {
			upgraded = true
		}
	}
	if !upgraded {
		t.Fatalf("expected projected_cost_cutoff lock to upgrade to cost_cutoff once BilledCostUSD hits cap, got %+v", dec.Actions)
	}
}

func TestCostAwareBalanceAccountsForDiskReserve(t *testing.T) {
	loc, _ := time.LoadLocation("Asia/Shanghai")
	now := time.Date(2027, 1, 1, 10, 0, 0, 0, loc)
	pool := domain.PoolConfig{
		Enabled:         true,
		Timezone:        "Asia/Shanghai",
		ActiveStartHour: 8,
		ActiveEndHour:   24,
		PeakStartHour:   19,
		PeakEndHour:     24,
		Strategy:        domain.StrategySmartHybrid,
	}
	// Identical traffic (0 GB) and cost ($0) on Day 1, but hk2 has 50% higher disk rate ($0.000418 vs $0.000279).
	// hk has nearly 2x the runnable cost budget (~223h vs ~119h), so hk must get significantly higher weight & hours from Day 1.
	servers := []domain.Server{
		{ID: 1, Name: "hk", Site: domain.SiteIntl, InPool: true, Priority: 10, MaxTrafficGB: 180, MaxCostUSD: 0.45, RunHourlyRate: 0.0012786, StopHourlyRate: 0.0002786},
		{ID: 2, Name: "hk2", Site: domain.SiteIntl, InPool: true, Priority: 20, MaxTrafficGB: 180, MaxCostUSD: 0.45, RunHourlyRate: 0.0014179, StopHourlyRate: 0.0004179},
	}
	sched := BuildDailySchedule(pool, servers, now)
	if len(sched.ServerPlans) != 2 {
		t.Fatalf("expected 2 server plans, got %d", len(sched.ServerPlans))
	}
	hkPlan, hk2Plan := sched.ServerPlans[0], sched.ServerPlans[1]
	if hkPlan.WeightPct <= hk2Plan.WeightPct+15 {
		t.Fatalf("expected hk weight significantly higher than hk2 due to lower disk cost, got hk=%d%% hk2=%d%%", hkPlan.WeightPct, hk2Plan.WeightPct)
	}
	if hkPlan.ScheduledHours <= hk2Plan.ScheduledHours {
		t.Fatalf("expected hk to get more daily hours than hk2, got hk=%dh hk2=%dh", hkPlan.ScheduledHours, hk2Plan.ScheduledHours)
	}
}

func TestCostAwareBalanceByHourlyRateAndCap(t *testing.T) {
	loc, _ := time.LoadLocation("Asia/Shanghai")
	now := time.Date(2027, 1, 5, 12, 0, 0, 0, loc)
	pool := domain.PoolConfig{
		Enabled:         true,
		Timezone:        "Asia/Shanghai",
		ActiveStartHour: 8,
		ActiveEndHour:   24,
		PeakStartHour:   19,
		PeakEndHour:     24,
		Strategy:        domain.StrategySmartHybrid,
	}
	// Same traffic cap & usage, same cost cap, but exp costs 2.5x per running hour.
	servers := []domain.Server{
		{ID: 1, Name: "cheap", Site: domain.SiteIntl, InPool: true, Priority: 10, MaxTrafficGB: 180, MaxCostUSD: 0.45, RunHourlyRate: 0.0010, StopHourlyRate: 0.0002},
		{ID: 2, Name: "exp", Site: domain.SiteIntl, InPool: true, Priority: 20, MaxTrafficGB: 180, MaxCostUSD: 0.45, RunHourlyRate: 0.0022, StopHourlyRate: 0.0002},
	}
	sched := BuildDailySchedule(pool, servers, now)
	if sched.ServerPlans[0].WeightPct <= sched.ServerPlans[1].WeightPct+25 {
		t.Fatalf("expected cheaper node to receive much higher weight, got cheap=%d%% exp=%d%%", sched.ServerPlans[0].WeightPct, sched.ServerPlans[1].WeightPct)
	}
}

func TestCostImbalanceRebalancesEvenWhenTrafficLow(t *testing.T) {
	loc, _ := time.LoadLocation("Asia/Shanghai")
	now := time.Date(2027, 1, 15, 20, 0, 0, 0, loc)
	pool := domain.PoolConfig{
		Enabled:         true,
		Timezone:        "Asia/Shanghai",
		ActiveStartHour: 8,
		ActiveEndHour:   24,
		PeakStartHour:   19,
		PeakEndHour:     24,
		Strategy:        domain.StrategySmartHybrid,
		CurrentServerID: 2,
	}
	// Traffic is nearly unused on both, but hk2 is much closer to its cost budget than hk.
	servers := []domain.Server{
		{ID: 1, Name: "hk", Site: domain.SiteIntl, InPool: true, Priority: 10, Status: domain.StatusStopped, MaxTrafficGB: 180, MaxCostUSD: 0.45, UsedTrafficGB: 18, BilledCostUSD: 0.16, RunHourlyRate: 0.00128, StopHourlyRate: 0.00028},
		{ID: 2, Name: "hk2", Site: domain.SiteIntl, InPool: true, Priority: 20, Status: domain.StatusRunning, MaxTrafficGB: 180, MaxCostUSD: 0.45, UsedTrafficGB: 12, BilledCostUSD: 0.24, RunHourlyRate: 0.00142, StopHourlyRate: 0.00042},
	}
	sched := BuildDailySchedule(pool, servers, now)
	if sched.ServerPlans[0].WeightPct < 75 {
		t.Fatalf("expected hk to absorb >=75%% weight to protect cost-tight hk2, got hk=%d%% hk2=%d%%", sched.ServerPlans[0].WeightPct, sched.ServerPlans[1].WeightPct)
	}
	dec := EvaluatePool(pool, servers, now)
	if dec.TargetServerID != 1 {
		t.Fatalf("expected hk (#1) to take over from cost-tight hk2 (#2), got target #%d", dec.TargetServerID)
	}
}

func TestFullMonthCostAndTrafficBalance(t *testing.T) {
	loc, _ := time.LoadLocation("Asia/Shanghai")
	pool := domain.PoolConfig{
		Enabled:         true,
		Timezone:        "Asia/Shanghai",
		ActiveStartHour: 13, // 11 active hours/day (341h/month, matching real hk+hk2 capacity)
		ActiveEndHour:   24,
		PeakStartHour:   19,
		PeakEndHour:     24,
		Strategy:        domain.StrategySmartHybrid,
	}
	servers := []domain.Server{
		{ID: 1, Name: "hk", Site: domain.SiteIntl, InPool: true, Priority: 10, MaxTrafficGB: 180, MaxCostUSD: 0.45, RunHourlyRate: 0.0012786, StopHourlyRate: 0.0002786},
		{ID: 2, Name: "hk2", Site: domain.SiteIntl, InPool: true, Priority: 20, MaxTrafficGB: 180, MaxCostUSD: 0.45, RunHourlyRate: 0.0014179, StopHourlyRate: 0.0004179},
	}
	exactCost := []float64{0, 0}
	realRun := []float64{0.00122, 0.00142}
	realStop := []float64{0.00028, 0.00045}

	for day := 1; day <= 31; day++ {
		now := time.Date(2027, 1, day, 13, 0, 0, 0, loc)
		sched := BuildDailySchedule(pool, servers, now)
		for i := range servers {
			if !sched.ServerPlans[i].Eligible {
				t.Fatalf("day %d: expected %s to stay unlocked with balanced scheduling, billed=$%.3f", day, servers[i].Name, exactCost[i])
			}
			rh := float64(sched.ServerPlans[i].ScheduledHours)
			sh := 24.0 - rh
			exactCost[i] += rh*realRun[i] + sh*realStop[i]
			servers[i].BilledCostUSD = float64(int(exactCost[i]*100)) / 100.0
			servers[i].UsedTrafficGB += rh * 0.16
		}
	}
	for i, s := range servers {
		if exactCost[i] > s.MaxCostUSD {
			t.Fatalf("expected %s month-end cost <= $%.2f, got $%.3f", s.Name, s.MaxCostUSD, exactCost[i])
		}
	}
	if diff := exactCost[0] - exactCost[1]; diff > 0.03 || diff < -0.03 {
		t.Fatalf("expected balanced month-end costs within $0.03, got hk=$%.3f hk2=$%.3f", exactCost[0], exactCost[1])
	}
}

func TestReconcileBilledCostIgnoresDiskOnlyDelta(t *testing.T) {
	now := time.Date(2027, 1, 10, 12, 0, 0, 0, time.UTC)
	s := domain.Server{
		ID:                1,
		BilledCostUSD:     0.10,
		StopHourlyRate:    0.00042,
		LearnedHourlyRate: 0.00125,
		AccruedRunHours:   1.2,
		AccruedStopHours:  24.0, // estDisk = 0.00042 * 25.2 = $0.01058 > $0.01 delta
	}
	ReconcileBilledCost(&s, 0.11, true, now)
	if s.LearnedHourlyRate != 0.00125 {
		t.Fatalf("expected disk-only $0.01 BSS delta not to corrupt LearnedHourlyRate, got %.5f", s.LearnedHourlyRate)
	}
}

func TestStaleLearnedStopRateNoDay1Lock(t *testing.T) {
	loc, _ := time.LoadLocation("Asia/Shanghai")
	day1 := time.Date(2027, 1, 1, 2, 0, 0, 0, loc)
	s := domain.Server{
		ID:              1,
		Name:            "hk2",
		InPool:          true,
		Status:          domain.StatusStopped,
		MaxTrafficGB:    180,
		MaxCostUSD:      0.45,
		BilledCostUSD:   0,
		RunHourlyRate:   0.0014,
		StopHourlyRate:  0.00042,
		LearnedStopRate: 0.00070, // stale high rate from previous month ($0.52 > $0.43)
	}
	ev := EvaluateServerInTZ(s, day1, "Asia/Shanghai")
	if ev.ShouldCutoff {
		t.Fatalf("expected Day 1 $0-billed server not to false-lock on stale LearnedStopRate, got %+v", ev)
	}
}

func TestClearCurrentDutyOnIdleExhaustedDisabled(t *testing.T) {
	loc, _ := time.LoadLocation("Asia/Shanghai")
	idleTime := time.Date(2027, 1, 1, 1, 5, 0, 0, loc)
	activeTime := time.Date(2027, 1, 1, 8, 5, 0, 0, loc)

	basePool := domain.PoolConfig{
		Enabled:         true,
		Timezone:        "Asia/Shanghai",
		ActiveStartHour: 8,
		ActiveEndHour:   24,
		PeakStartHour:   19,
		PeakEndHour:     24,
		Strategy:        domain.StrategySmartHybrid,
		CurrentServerID: 1,
	}
	servers := []domain.Server{
		{ID: 1, Name: "hk", Site: domain.SiteIntl, InPool: true, Priority: 10, Status: domain.StatusStopped, MaxTrafficGB: 180, MaxCostUSD: 0.45},
		{ID: 2, Name: "hk2", Site: domain.SiteIntl, InPool: true, Priority: 20, Status: domain.StatusStopped, MaxTrafficGB: 180, MaxCostUSD: 0.45},
	}

	// 1. Idle sleep window must clear stale CurrentServerID.
	decIdle := EvaluatePool(basePool, servers, idleTime)
	if decIdle.Phase != "idle" || decIdle.TargetServerID != 0 || !decIdle.ClearCurrentDuty {
		t.Fatalf("expected idle phase to set ClearCurrentDuty=true and TargetServerID=0, got %+v", decIdle)
	}

	// 2. Manual forced idle slot must also clear CurrentServerID.
	forcedIdlePool := basePool
	forcedIdlePool.ManualScheduleDate = "2027-01-01"
	forcedIdlePool.ManualHourlyOverrides = map[int]int64{8: domain.ManualSlotForceIdle}
	decForceIdle := EvaluatePool(forcedIdlePool, servers, activeTime)
	if decForceIdle.Phase != "idle" || !decForceIdle.ClearCurrentDuty {
		t.Fatalf("expected manual forced idle to set ClearCurrentDuty=true, got %+v", decForceIdle)
	}

	// 3. Disabled pool must clear CurrentServerID.
	disabledPool := basePool
	disabledPool.Enabled = false
	decDisabled := EvaluatePool(disabledPool, servers, activeTime)
	if decDisabled.Phase != "disabled" || !decDisabled.ClearCurrentDuty {
		t.Fatalf("expected disabled pool to set ClearCurrentDuty=true, got %+v", decDisabled)
	}

	// 4. All exhausted pool must clear CurrentServerID.
	lockedServers := []domain.Server{
		{ID: 1, Name: "hk", Site: domain.SiteIntl, InPool: true, Status: domain.StatusStopped, MaxTrafficGB: 180, MaxCostUSD: 0.45, UsedTrafficGB: 160},
	}
	decExhausted := EvaluatePool(basePool, lockedServers, activeTime)
	if decExhausted.Phase != "all_exhausted" || !decExhausted.ClearCurrentDuty {
		t.Fatalf("expected all_exhausted to set ClearCurrentDuty=true, got %+v", decExhausted)
	}

	// 5. After CurrentServerID is cleared during idle, waking up at 08:05 assigns fresh duty and resets slice tracking.
	wakePool := basePool
	wakePool.CurrentServerID = 0
	decWake := EvaluatePool(wakePool, servers, activeTime)
	if decWake.TargetServerID == 0 || !decWake.ResetSliceTracking || decWake.ClearCurrentDuty {
		t.Fatalf("expected clean wake-up duty assignment with ResetSliceTracking=true, got %+v", decWake)
	}
}
