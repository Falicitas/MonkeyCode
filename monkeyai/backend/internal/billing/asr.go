package billing

import (
	"errors"
	"math/big"
)

const MaxASRSeconds = 120

type ASRRate struct {
	PerMinute  Amount `json:"audio_credits_per_minute"`
	Multiplier Amount `json:"credit_multiplier"`
}

// 预留向上取至通道最小单位，实扣按原始分数一次舍入。
func (r ASRRate) amount(ms int64, remote, reserve bool) (Amount, error) {
	if ms < 0 || ms > MaxASRSeconds*1000 || r.PerMinute < 0 || r.Multiplier <= 0 {
		return 0, errors.New("语音时长、单价或倍率无效")
	}
	step := int64(1)
	if remote {
		step = 10000
	}
	n := new(big.Int).Mul(big.NewInt(int64(r.PerMinute)), big.NewInt(int64(r.Multiplier)))
	n.Mul(n, big.NewInt(ms))
	d := big.NewInt(60000 * scale * step)
	if reserve {
		n.Add(n, big.NewInt(d.Int64()-1))
	} else {
		n.Add(n, big.NewInt(d.Int64()/2))
	}
	n.Quo(n, d)
	n.Mul(n, big.NewInt(step))
	if !n.IsInt64() || n.Int64() > int64(maxAmount) {
		return 0, errors.New("语音积分超出允许范围")
	}
	return Amount(n.Int64()), nil
}

func (r ASRRate) Quote(seconds int, available Amount, remote bool) (int, Amount, error) {
	if seconds < 1 || seconds > MaxASRSeconds {
		return 0, 0, errors.New("语音时长必须为 1 至 120 秒")
	}
	lo, hi := 0, seconds
	var reserved Amount
	for lo < hi {
		mid := (lo + hi + 1) / 2
		amount, err := r.amount(int64(mid)*1000, remote, true)
		if err != nil {
			return 0, 0, err
		}
		if amount > 0 && amount > available {
			hi = mid - 1
		} else {
			lo = mid
			reserved = amount
		}
	}
	if lo == 0 {
		return 0, 0, insufficient
	}
	return lo, reserved, nil
}
