package domain

import "time"

// Built-in internal safety margins & refresh-delta circuit breakers.
const (
	// InternalTrafficBufferGB reserves 30GB internally to absorb Aliyun CDT API delay.
	InternalTrafficBufferGB = 30.0
	// InternalCostBufferUSD reserves $0.02 internally when real-time cost projection is active.
	InternalCostBufferUSD = 0.02
	// InternalCostBufferFallbackUSD reserves $0.05 internally when no hourly rate is available yet.
	InternalCostBufferFallbackUSD = 0.05
	// GlobalRefreshTrafficDeltaGB triggers immediate stop+switch when traffic jumps >30GB between two refreshes
	// (overridden during peak hours when PeakMaxSliceGB > 0).
	GlobalRefreshTrafficDeltaGB = 30.0
	// GlobalRefreshCostDeltaUSD triggers immediate stop+switch when cost jumps >$0.05 between two refreshes.
	GlobalRefreshCostDeltaUSD = 0.05
	// MinSmartRotationInstances is the minimum healthy machine count for multi-machine rotation.
	MinSmartRotationInstances = 2
	// MaxKeepAliveFailures before a preempted duty instance triggers pool failover.
	MaxKeepAliveFailures = 3
	// KeepAliveFailCooldown automatically restores a server after consecutive start failures (e.g. transient NoStock).
	KeepAliveFailCooldown = 2 * time.Hour
	// ProjectedCutoffCooldown pauses a server stopped by projected cost to let BSS settle before confirming a full-month lock.
	ProjectedCutoffCooldown = 4 * time.Hour
	// MaxSingleAccrualHours caps one accrual step to avoid post-downtime double counting.
	MaxSingleAccrualHours = 6.0
)

const (
	LockReasonCost          = "cost_cutoff"
	LockReasonProjectedCost = "projected_cost_cutoff"
	LockReasonTraffic       = "traffic_cutoff"
)

type RotationStrategy string

const (
	StrategySmartHybrid          RotationStrategy = "smart_hybrid"
	StrategyExhaustSequential    RotationStrategy = "exhaust_sequential"
	StrategyContinuousRoundRobin RotationStrategy = "continuous_round_robin"
)

const (
	ManualRevertNextSlot = "next_slot"
	ManualRevertDuration = "duration"
	ManualRevertNextDay  = "next_day"
	ManualRevertNever    = "never"

	// ManualSlotForceIdle is the sentinel ServerID in ManualHourlyOverrides to force sleep for an hour.
	ManualSlotForceIdle int64 = -1
)

const (
	StatusRunning  = "Running"
	StatusStarting = "Starting"
	StatusStopping = "Stopping"
	StatusStopped  = "Stopped"
	StatusUnknown  = "Unknown"
)

const (
	StopModeStopCharging = "StopCharging"
	StopModeKeepCharging = "KeepCharging"
)

const (
	SiteIntl  = "intl"
	SiteChina = "china"
)

// Server represents one Aliyun ECS instance managed in the smart rotation pool.
type Server struct {
	ID              int64     `json:"id"`
	Name            string    `json:"name"`
	Site            string    `json:"site"` // "intl" | "china"
	Region          string    `json:"region"`
	InstanceID      string    `json:"instance_id"`
	AccessKeyID     string    `json:"access_key_id"`
	AccessKeySecret string    `json:"access_key_secret,omitempty"`
	InPool              bool      `json:"in_pool"`
	KeepAlive           bool      `json:"keep_alive"`       // 抢占式实例保活开关（阈值熔断与闲时关机优先于保活）
	KeepAliveFails      int       `json:"keep_alive_fails"` // 连续抢占拉起失败次数，满 3 次自动故障转移
	LastKeepAliveFailAt time.Time `json:"last_keep_alive_fail_at,omitempty"`
	Priority            int       `json:"priority"`
	MaxTrafficGB        float64   `json:"max_traffic_gb"` // Default 200
	MaxCostUSD          float64   `json:"max_cost_usd"`   // Default 0.50
	Status              string    `json:"status"`
	PublicIP            string    `json:"public_ip"`
	InstanceType        string    `json:"instance_type,omitempty"`
	ZoneID              string    `json:"zone_id,omitempty"`
	OSType              string    `json:"os_type,omitempty"`
	InstanceChargeType  string    `json:"instance_charge_type,omitempty"`
	SpotStrategy        string    `json:"spot_strategy,omitempty"`
	SpotDuration        int       `json:"spot_duration,omitempty"`
	UsedTrafficGB       float64   `json:"used_traffic_gb"`
	PrevTrafficGB       float64   `json:"prev_traffic_gb"`
	BilledCostUSD       float64   `json:"billed_cost_usd"`
	PrevCostUSD         float64   `json:"prev_cost_usd"`
	// Real-time cost projection (water-bucket unbilled ledger + live hourly pricing + BSS calibration)
	RunHourlyRate        float64   `json:"run_hourly_rate,omitempty"`         // API-fetched running rate (compute + disk)
	StopHourlyRate       float64   `json:"stop_hourly_rate,omitempty"`        // API-fetched stopped rate (PostPaid disks)
	LearnedHourlyRate    float64   `json:"learned_hourly_rate,omitempty"`     // Auto-calibrated running rate from BSS deltas
	LearnedStopRate      float64   `json:"learned_stop_rate,omitempty"`       // Auto-calibrated stopped rate from BSS deltas
	CustomHourlyRate     float64   `json:"custom_hourly_rate,omitempty"`      // Optional user override (>0)
	UnbilledCostUSD      float64   `json:"unbilled_cost_usd,omitempty"`       // Accumulated cost not yet reflected in BSS
	LastCostAccrualAt    time.Time `json:"last_cost_accrual_at,omitempty"`    // Last ledger accrual timestamp
	LastBillChangeAt     time.Time `json:"last_bill_change_at,omitempty"`     // Last time BSS BilledCostUSD increased
	LastPriceSyncAt      time.Time `json:"last_price_sync_at,omitempty"`      // Last time pricing APIs succeeded
	AccruedRunHours      float64   `json:"accrued_run_hours,omitempty"`       // Running hours accumulated since last BSS delta
	AccruedStopHours     float64   `json:"accrued_stop_hours,omitempty"`      // Stopped hours accumulated since last BSS delta
	LockedUntil          string    `json:"locked_until,omitempty"`
	LockReason           string    `json:"lock_reason,omitempty"`
	LastSyncAt           string    `json:"last_sync_at,omitempty"`
	LastError            string    `json:"last_error,omitempty"`
	LastActiveAt         time.Time `json:"last_active_at"`
}

// PoolConfig stores the streamlined smart rotation & manual override configuration.
type PoolConfig struct {
	Enabled             bool             `json:"enabled"`
	Timezone            string           `json:"timezone"`
	ActiveStartHour     int              `json:"active_start_hour"`
	ActiveEndHour       int              `json:"active_end_hour"`
	PeakStartHour       int              `json:"peak_start_hour"`
	PeakEndHour         int              `json:"peak_end_hour"`
	PeakMaxSliceGB      float64          `json:"peak_max_slice_gb"`
	Strategy            RotationStrategy `json:"strategy"`
	DefaultMaxTrafficGB float64          `json:"default_max_traffic_gb"`
	DefaultMaxCostUSD   float64          `json:"default_max_cost_usd"`
	StopMode            string           `json:"stop_mode"`
	MakeBeforeBreak     bool             `json:"make_before_break"`
	PollIntervalMinutes int              `json:"poll_interval_minutes"`
	// Active duty tracking
	CurrentServerID            int64     `json:"current_server_id"`
	CurrentSliceStartedAt      time.Time `json:"current_slice_started_at"`
	CurrentSliceStartTrafficGB float64   `json:"current_slice_start_traffic_gb"`
	// PeakOverrideUntil suppresses clock-aligned bounce-back after a burst-cap/delta handoff within the current slot.
	PeakOverrideUntil time.Time `json:"peak_override_until,omitempty"`
	// LastAllExhaustedAlertAt throttles repeated all-exhausted notifications.
	LastAllExhaustedAlertAt time.Time `json:"last_all_exhausted_alert_at,omitempty"`
	// Mihomo-style manual duty selection & auto-revert back to smart auto-scheduling
	ManualServerID                int64         `json:"manual_server_id,omitempty"`
	ManualSelectedAt              time.Time     `json:"manual_selected_at,omitempty"`
	ManualUntil                   time.Time     `json:"manual_until,omitempty"`
	ManualAutoRevertMode          string        `json:"manual_auto_revert_mode"`           // "next_slot" | "duration" | "next_day" | "never"
	ManualAutoRevertMinutes       int           `json:"manual_auto_revert_minutes"`        // used when mode == "duration" (default 120)
	ManualScheduleDate            string        `json:"manual_schedule_date,omitempty"`    // YYYY-MM-DD in Pool.Timezone
	ManualHourlyOverrides         map[int]int64 `json:"manual_hourly_overrides,omitempty"` // hour(0..23) -> serverID (>0) or -1 (force idle)
	ManualOverridesAutoResetDaily bool          `json:"manual_overrides_auto_reset_daily"` // auto-clear hourly overrides next day
}

// NotifyConfig stores optional Telegram / Webhook notification settings.
type NotifyConfig struct {
	ProxyURL             string `json:"proxy_url"`         // 可选：http://、https://、socks5:// 代理地址
	TelegramEnabled      bool   `json:"telegram_enabled"`
	TelegramAPIBase      string `json:"telegram_api_base"` // 可选：自定义 Telegram 反代地址，留空默认 https://api.telegram.org
	TelegramBotToken     string `json:"telegram_bot_token,omitempty"`
	TelegramChatID       string `json:"telegram_chat_id"`
	WebhookEnabled       bool   `json:"webhook_enabled"`
	WebhookURL           string `json:"webhook_url"`
	WeeklyReportEnabled  bool   `json:"weekly_report_enabled"`   // 每周一 08:00 定时发送流量与费用周报
	LastWeeklyReportDate string `json:"last_weekly_report_date"` // YYYY-MM-DD 防止同一天重复推送
}

// EventLog records every automated or manual action.
type EventLog struct {
	ID      int64  `json:"id"`
	Time    string `json:"time"`
	Level   string `json:"level"`
	Server  string `json:"server"`
	Action  string `json:"action"`
	Message string `json:"message"`
}

// PasskeyCredential stores a registered WebAuthn ES256 Passkey for HTTPS passwordless login.
type PasskeyCredential struct {
	ID           string `json:"id"`
	Name         string `json:"name"`
	PublicKeyB64 string `json:"public_key_b64,omitempty"`
	SignCount    uint32 `json:"sign_count"`
	CreatedAt    string `json:"created_at"`
}

// AuthConfig stores the admin password hash and registered Passkeys.
type AuthConfig struct {
	PasswordHash string              `json:"password_hash,omitempty"`
	Passkeys     []PasskeyCredential `json:"passkeys"`
}

// AppState is the persisted root state saved atomically to /data/state.json.
type AppState struct {
	NextServerID int64        `json:"next_server_id"`
	NextEventID  int64        `json:"next_event_id"`
	Auth         AuthConfig   `json:"auth"`
	Pool         PoolConfig   `json:"pool"`
	Notify       NotifyConfig `json:"notify"`
	Servers      []Server     `json:"servers"`
	Events       []EventLog   `json:"events"`
}

func DefaultState() AppState {
	return AppState{
		NextServerID: 1,
		NextEventID:  1,
		Auth: AuthConfig{
			Passkeys: []PasskeyCredential{},
		},
		Pool: PoolConfig{
			Enabled:                       true,
			Timezone:                      "Asia/Shanghai",
			ActiveStartHour:               8,
			ActiveEndHour:                 24,
			PeakStartHour:                 18,
			PeakEndHour:                   24,
			PeakMaxSliceGB:                35,
			Strategy:                      StrategySmartHybrid,
			DefaultMaxTrafficGB:           200,
			DefaultMaxCostUSD:             0.50,
			StopMode:                      StopModeStopCharging,
			MakeBeforeBreak:               true,
			PollIntervalMinutes:           5,
			ManualAutoRevertMode:          ManualRevertNextSlot,
			ManualAutoRevertMinutes:       120,
			ManualOverridesAutoResetDaily: true,
		},
		Notify: NotifyConfig{
			WeeklyReportEnabled: true,
		},
		Servers: []Server{},
		Events:  []EventLog{},
	}
}
