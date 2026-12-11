package model

import (
	"time"

	"newapi/common"
)

// ConversationLog 保存中转请求的原始请求体与响应体，仅管理员可查看。
type ConversationLog struct {
	Id         int    `json:"id"`
	CreatedAt  int64  `json:"created_at" gorm:"bigint;index"`
	UserId     int    `json:"user_id" gorm:"index"`
	Username   string `json:"username" gorm:"type:varchar(64);index"`
	TokenId    int    `json:"token_id"`
	TokenName  string `json:"token_name" gorm:"type:varchar(128)"`
	ModelName  string `json:"model_name" gorm:"type:varchar(128);index"`
	Path       string `json:"path" gorm:"type:varchar(255)"`
	RequestId  string `json:"request_id" gorm:"type:varchar(64);index"`
	StatusCode int    `json:"status_code"`
	IsStream   bool   `json:"is_stream"`
	Request    string `json:"request,omitempty" gorm:"type:text"`
	Response   string `json:"response,omitempty" gorm:"type:text"`
}

type ConversationLogFilter struct {
	UserId         int
	Username       string
	ModelName      string
	RequestId      string
	StartTimestamp int64
	EndTimestamp   int64
}

func CreateConversationLog(log *ConversationLog) error {
	return DB.Create(log).Error
}

// GetConversationLogs 分页列表，不返回请求/响应正文以减小体积。
func GetConversationLogs(f ConversationLogFilter, startIdx int, num int) (logs []*ConversationLog, total int64, err error) {
	tx := DB.Model(&ConversationLog{})
	if f.UserId != 0 {
		tx = tx.Where("user_id = ?", f.UserId)
	}
	if f.Username != "" {
		tx = tx.Where("username = ?", f.Username)
	}
	if f.ModelName != "" {
		tx = tx.Where("model_name = ?", f.ModelName)
	}
	if f.RequestId != "" {
		tx = tx.Where("request_id = ?", f.RequestId)
	}
	if f.StartTimestamp != 0 {
		tx = tx.Where("created_at >= ?", f.StartTimestamp)
	}
	if f.EndTimestamp != 0 {
		tx = tx.Where("created_at <= ?", f.EndTimestamp)
	}
	if err = tx.Count(&total).Error; err != nil {
		return nil, 0, err
	}
	err = tx.Omit("request", "response").Order("id desc").Limit(num).Offset(startIdx).Find(&logs).Error
	return logs, total, err
}

func GetConversationLogById(id int) (*ConversationLog, error) {
	var log ConversationLog
	err := DB.First(&log, id).Error
	return &log, err
}

// CleanupConversationLogs 定期删除超过保留天数的记录，days<=0 表示不清理。
func CleanupConversationLogs(days int) {
	if days <= 0 {
		return
	}
	for {
		cutoff := time.Now().Add(-time.Duration(days) * 24 * time.Hour).Unix()
		result := DB.Where("created_at < ?", cutoff).Delete(&ConversationLog{})
		if result.Error != nil {
			common.SysError(common.LogText("cleanup conversation logs failed: %s", result.Error.Error()))
		} else if result.RowsAffected > 0 {
			common.SysLog(common.LogText("cleaned up %d conversation logs", result.RowsAffected))
		}
		time.Sleep(time.Hour)
	}
}
