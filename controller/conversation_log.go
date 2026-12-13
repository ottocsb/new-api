package controller

import (
	"strconv"

	"newapi/common"
	"newapi/model"

	"github.com/gin-gonic/gin"
)

func conversationLogFilterFromQuery(c *gin.Context) model.ConversationLogFilter {
	userId, _ := strconv.Atoi(c.Query("user_id"))
	startTimestamp, _ := strconv.ParseInt(c.Query("start_timestamp"), 10, 64)
	endTimestamp, _ := strconv.ParseInt(c.Query("end_timestamp"), 10, 64)
	return model.ConversationLogFilter{
		UserId:         userId,
		Username:       c.Query("username"),
		ModelName:      c.Query("model_name"),
		RequestId:      c.Query("request_id"),
		ConversationId: c.Query("conversation_id"),
		StartTimestamp: startTimestamp,
		EndTimestamp:   endTimestamp,
	}
}

// GetConversations 管理员按对话聚合分页查看。
func GetConversations(c *gin.Context) {
	pageInfo := common.GetPageQuery(c)
	items, total, err := model.GetConversations(conversationLogFilterFromQuery(c), pageInfo.GetStartIdx(), pageInfo.GetPageSize())
	if err != nil {
		common.ApiError(c, err)
		return
	}
	pageInfo.SetTotal(int(total))
	pageInfo.SetItems(items)
	common.ApiSuccess(c, pageInfo)
}

// GetConversationRounds 管理员查看一段对话的轮次列表（不含正文）；
// 带 recent=N 时返回最近 N 轮（含请求/响应正文，最多 50 轮），用于拼接对话；before=id 向前翻页。
func GetConversationRounds(c *gin.Context) {
	limit, withBody := 2000, false
	if recent, _ := strconv.Atoi(c.Query("recent")); recent > 0 {
		limit, withBody = min(recent, 50), true
	}
	beforeId, _ := strconv.Atoi(c.Query("before"))
	logs, err := model.GetConversationRounds(c.Param("id"), limit, withBody, beforeId)
	if err != nil {
		common.ApiError(c, err)
		return
	}
	common.ApiSuccess(c, logs)
}

// GetConversationLogs 管理员分页查看对话记录列表（不含正文）。
func GetConversationLogs(c *gin.Context) {
	pageInfo := common.GetPageQuery(c)
	logs, total, err := model.GetConversationLogs(conversationLogFilterFromQuery(c), pageInfo.GetStartIdx(), pageInfo.GetPageSize())
	if err != nil {
		common.ApiError(c, err)
		return
	}
	pageInfo.SetTotal(int(total))
	pageInfo.SetItems(logs)
	common.ApiSuccess(c, pageInfo)
}

// GetConversationLog 管理员查看单条对话记录的完整请求和响应。
func GetConversationLog(c *gin.Context) {
	id, err := strconv.Atoi(c.Param("id"))
	if err != nil {
		common.ApiErrorMsg(c, "invalid id")
		return
	}
	log, err := model.GetConversationLogById(id)
	if err != nil {
		common.ApiError(c, err)
		return
	}
	common.ApiSuccess(c, log)
}
