package middleware

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"net/http"
	"strconv"
	"strings"

	"newapi/common"
	"newapi/constant"
	"newapi/model"

	"github.com/bytedance/gopkg/util/gopool"
	"github.com/gin-gonic/gin"
	"github.com/tidwall/gjson"
	"github.com/tidwall/sjson"
)

var (
	conversationLogEnabled  = common.GetEnvOrDefaultBool("CONVERSATION_LOG_ENABLED", true)
	conversationLogMaxBytes = common.GetEnvOrDefault("CONVERSATION_LOG_MAX_BYTES", 1<<20) // 请求/响应各自上限
)

// conversationLogWriter 透传响应，同时复制一份（有上限）用于保存。
type conversationLogWriter struct {
	gin.ResponseWriter
	body *bytes.Buffer
}

func (w *conversationLogWriter) Write(b []byte) (int, error) {
	if remain := conversationLogMaxBytes - w.body.Len(); remain > 0 {
		if len(b) > remain {
			w.body.Write(b[:remain])
		} else {
			w.body.Write(b)
		}
	}
	return w.ResponseWriter.Write(b)
}

func (w *conversationLogWriter) WriteString(s string) (int, error) {
	return w.Write([]byte(s))
}

// Unwrap 让 http.ResponseController 能拿到底层连接（流式写超时依赖它）。
func (w *conversationLogWriter) Unwrap() http.ResponseWriter {
	return w.ResponseWriter
}

// textOf 取消息 content 的纯文本，兼容字符串和 [{type,text}] 数组两种写法，
// 忽略 cache_control 等每轮会变的字段。
func textOf(content gjson.Result) string {
	if content.Type == gjson.String {
		return content.String()
	}
	var sb strings.Builder
	for _, part := range content.Get("#.text").Array() {
		sb.WriteString(part.String())
	}
	if sb.Len() == 0 {
		return content.Raw
	}
	return sb.String()
}

// firstUserText 取请求中第一条用户消息的文本：
// OpenAI/Claude 的 messages、Responses 的 input、Gemini 的 contents。
func firstUserText(body []byte) string {
	for _, path := range []string{"messages", "input", "contents"} {
		list := gjson.GetBytes(body, path)
		if list.Type == gjson.String {
			return list.String()
		}
		for _, msg := range list.Array() {
			if msg.Get("role").String() != "user" {
				continue
			}
			if parts := msg.Get("parts"); parts.Exists() {
				return textOf(parts)
			}
			return textOf(msg.Get("content"))
		}
	}
	return ""
}

// 客户端自带的会话 ID 请求头：Claude Code、Codex（与它们的 /resume 会话一致）。
var conversationSessionHeaders = []string{"X-Claude-Code-Session-Id", "Session-Id", "Session_id", "Thread-Id"}

// conversationIdOf 优先使用客户端自带的会话 ID；没有时，
// 同一用户、首条用户消息相同的请求视为同一对话（客户端每轮都会带上完整历史）。
func conversationIdOf(userId int, header http.Header, body []byte) string {
	key := ""
	for _, name := range conversationSessionHeaders {
		if v := strings.TrimSpace(header.Get(name)); v != "" {
			key = "session\x00" + v
			break
		}
	}
	if key == "" {
		first := firstUserText(body)
		if first == "" {
			return ""
		}
		key = "first\x00" + first
	}
	sum := sha256.Sum256([]byte(strconv.Itoa(userId) + "\x00" + key))
	return hex.EncodeToString(sum[:16])
}

// isModelItem 判断历史中的一项是否为模型产出（客户端回传的上一轮回复）。
func isModelItem(item gjson.Result) bool {
	switch item.Get("role").String() {
	case "assistant", "model":
		return true
	}
	switch item.Get("type").String() {
	case "function_call", "custom_tool_call", "reasoning", "web_search_call", "local_shell_call":
		return true
	}
	return false
}

var conversationSystemFields = []string{"system", "instructions", "systemInstruction", "system_instruction"}

// incrementalRequest 只保留本轮新增的内容：客户端每轮都会带上完整历史，这里截掉最后一条
// 模型回复及之前的消息（它们已存于前面轮次），非首轮同时去掉 system/tools。
// 加上 _omitted（省略的历史条数）和 _system_hash（区分主对话与旁路请求），供前端逐轮拼接。
func incrementalRequest(body []byte) []byte {
	if !gjson.ValidBytes(body) {
		return body
	}
	for _, path := range []string{"messages", "input", "contents"} {
		list := gjson.GetBytes(body, path)
		if !list.IsArray() {
			continue
		}
		items := list.Array()
		system := ""
		for _, field := range conversationSystemFields {
			if v := gjson.GetBytes(body, field); v.Exists() {
				system = v.Raw
				break
			}
		}
		if system == "" && len(items) > 0 {
			if role := items[0].Get("role").String(); role == "system" || role == "developer" {
				system = items[0].Raw
			}
		}
		sum := sha256.Sum256([]byte(system))
		start := 0
		for i, item := range items {
			if isModelItem(item) {
				start = i + 1
			}
		}
		out := body
		if start > 0 {
			raws := make([]string, 0, len(items)-start)
			for _, item := range items[start:] {
				raws = append(raws, item.Raw)
			}
			var err error
			if out, err = sjson.SetRawBytes(out, path, []byte("["+strings.Join(raws, ",")+"]")); err != nil {
				return body
			}
			for _, field := range append(conversationSystemFields, "tools") {
				out, _ = sjson.DeleteBytes(out, field)
			}
		}
		out, _ = sjson.SetBytes(out, "_omitted", start)
		out, _ = sjson.SetBytes(out, "_system_hash", hex.EncodeToString(sum[:4]))
		return out
	}
	return body
}

func truncateConversationBody(b []byte) string {
	if len(b) > conversationLogMaxBytes {
		b = b[:conversationLogMaxBytes]
	}
	return strings.ToValidUTF8(string(b), "")
}

// ConversationLog 保存中转请求的请求体和响应体，供管理员查看。
// 需挂在 Distribute 之后，以便拿到模型名。
func ConversationLog() gin.HandlerFunc {
	return func(c *gin.Context) {
		if !conversationLogEnabled || c.Request.Method != http.MethodPost {
			c.Next()
			return
		}
		writer := &conversationLogWriter{ResponseWriter: c.Writer, body: bytes.NewBuffer(nil)}
		c.Writer = writer
		c.Next()

		var request, conversationId string
		userId := c.GetInt("id")
		if storage, err := common.GetBodyStorage(c); err == nil {
			if data, err := storage.Bytes(); err == nil {
				request = truncateConversationBody(incrementalRequest(data))
				conversationId = conversationIdOf(userId, c.Request.Header, data)
			}
		}
		log := &model.ConversationLog{
			CreatedAt:      common.GetTimestamp(),
			UserId:         userId,
			Username:       common.GetContextKeyString(c, constant.ContextKeyUserName),
			TokenId:        c.GetInt("token_id"),
			TokenName:      c.GetString("token_name"),
			ModelName:      common.GetContextKeyString(c, constant.ContextKeyOriginalModel),
			Path:           c.Request.URL.Path,
			RequestId:      c.GetString(common.RequestIdKey),
			ConversationId: conversationId,
			StatusCode:     writer.Status(),
			IsStream:       strings.HasPrefix(writer.Header().Get("Content-Type"), "text/event-stream"),
			Request:        request,
			Response:       truncateConversationBody(writer.body.Bytes()),
		}
		gopool.Go(func() {
			if err := model.CreateConversationLog(log); err != nil {
				common.SysError(common.LogText("save conversation log failed: %s", err.Error()))
			}
		})
	}
}
