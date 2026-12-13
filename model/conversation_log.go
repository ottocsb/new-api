package model

import (
	"slices"
	"time"

	"newapi/common"

	"gorm.io/gorm"
)

// ConversationLog 保存中转请求的原始请求体与响应体，仅管理员可查看。
type ConversationLog struct {
	Id        int    `json:"id"`
	CreatedAt int64  `json:"created_at" gorm:"bigint;index"`
	UserId    int    `json:"user_id" gorm:"index"`
	Username  string `json:"username" gorm:"type:varchar(64);index"`
	TokenId   int    `json:"token_id"`
	TokenName string `json:"token_name" gorm:"type:varchar(128)"`
	ModelName string `json:"model_name" gorm:"type:varchar(128);index"`
	Path      string `json:"path" gorm:"type:varchar(255)"`
	RequestId string `json:"request_id" gorm:"type:varchar(64);index"`
	// ConversationId 由用户 + system + 首条消息哈希得到，同一对话的多轮请求取值相同。
	ConversationId string `json:"conversation_id" gorm:"type:varchar(64);index"`
	StatusCode     int    `json:"status_code"`
	IsStream       bool   `json:"is_stream"`
	Request        string `json:"request,omitempty" gorm:"type:text"`
	Response       string `json:"response,omitempty" gorm:"type:text"`
}

type ConversationLogFilter struct {
	UserId         int
	Username       string
	ModelName      string
	RequestId      string
	ConversationId string
	StartTimestamp int64
	EndTimestamp   int64
}

func CreateConversationLog(log *ConversationLog) error {
	return DB.Create(log).Error
}

func (f ConversationLogFilter) apply(tx *gorm.DB) *gorm.DB {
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
	if f.ConversationId != "" {
		tx = tx.Where("conversation_id = ?", f.ConversationId)
	}
	return tx
}

// GetConversationLogs 分页列表，不返回请求/响应正文以减小体积。
func GetConversationLogs(f ConversationLogFilter, startIdx int, num int) (logs []*ConversationLog, total int64, err error) {
	tx := f.apply(DB.Model(&ConversationLog{}))
	if err = tx.Count(&total).Error; err != nil {
		return nil, 0, err
	}
	err = tx.Omit("request", "response").Order("id desc").Limit(num).Offset(startIdx).Find(&logs).Error
	return logs, total, err
}

// Conversation 是按 conversation_id 聚合后的一段对话。
type Conversation struct {
	ConversationId string `json:"conversation_id"`
	UserId         int    `json:"user_id"`
	Username       string `json:"username"`
	Rounds         int    `json:"rounds"`
	FirstAt        int64  `json:"first_at"`
	LastAt         int64  `json:"last_at"`
	LastId         int    `json:"last_id"`
	ModelName      string `json:"model_name" gorm:"-"`
}

// GetConversations 按对话聚合分页，按最近活跃时间倒序。
func GetConversations(f ConversationLogFilter, startIdx int, num int) (items []*Conversation, total int64, err error) {
	base := f.apply(DB.Model(&ConversationLog{})).Where("conversation_id <> ''")
	if err = base.Session(&gorm.Session{}).Distinct("conversation_id").Count(&total).Error; err != nil {
		return nil, 0, err
	}
	err = base.Select("conversation_id, MAX(user_id) AS user_id, MAX(username) AS username, COUNT(*) AS rounds, MIN(created_at) AS first_at, MAX(created_at) AS last_at, MAX(id) AS last_id").
		Group("conversation_id").Order("last_id desc").Limit(num).Offset(startIdx).Scan(&items).Error
	if err != nil || len(items) == 0 {
		return items, total, err
	}
	ids := make([]int, 0, len(items))
	for _, item := range items {
		ids = append(ids, item.LastId)
	}
	var latest []ConversationLog
	if err = DB.Select("id, model_name").Where("id IN ?", ids).Find(&latest).Error; err != nil {
		return nil, 0, err
	}
	models := make(map[int]string, len(latest))
	for _, l := range latest {
		models[l.Id] = l.ModelName
	}
	for _, item := range items {
		item.ModelName = models[item.LastId]
	}
	return items, total, nil
}

// GetConversationRounds 返回一段对话（id 小于 beforeId 时向前翻页）最近的 limit 轮，按时间正序；withBody 为 false 时不含请求/响应正文。
// 长对话可能有上千轮、每轮正文近 1MB，因此正文只按需取最近几轮。
func GetConversationRounds(conversationId string, limit int, withBody bool, beforeId int) (logs []*ConversationLog, err error) {
	tx := DB.Where("conversation_id = ?", conversationId)
	if beforeId > 0 {
		tx = tx.Where("id < ?", beforeId)
	}
	if !withBody {
		tx = tx.Omit("request", "response")
	}
	if err = tx.Order("id desc").Limit(limit).Find(&logs).Error; err != nil {
		return nil, err
	}
	slices.Reverse(logs)
	return logs, nil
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
