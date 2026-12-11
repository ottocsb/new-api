package controller

import (
	"strconv"

	"newapi/common"
	"newapi/model"

	"github.com/gin-gonic/gin"
)

// GetConversationLogs 管理员分页查看对话记录列表（不含正文）。
func GetConversationLogs(c *gin.Context) {
	pageInfo := common.GetPageQuery(c)
	userId, _ := strconv.Atoi(c.Query("user_id"))
	startTimestamp, _ := strconv.ParseInt(c.Query("start_timestamp"), 10, 64)
	endTimestamp, _ := strconv.ParseInt(c.Query("end_timestamp"), 10, 64)
	logs, total, err := model.GetConversationLogs(model.ConversationLogFilter{
		UserId:         userId,
		Username:       c.Query("username"),
		ModelName:      c.Query("model_name"),
		RequestId:      c.Query("request_id"),
		StartTimestamp: startTimestamp,
		EndTimestamp:   endTimestamp,
	}, pageInfo.GetStartIdx(), pageInfo.GetPageSize())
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
