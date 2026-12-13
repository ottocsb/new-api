import { useInfiniteQuery, useQuery } from '@tanstack/react-query'
import { useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'

import { Dialog } from '@/components/dialog'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Markdown } from '@/components/ui/markdown'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import dayjs from '@/lib/dayjs'
import { cn } from '@/lib/utils'

import {
  getConversationLog,
  getConversationRounds,
  type Conversation,
} from '../api'
import {
  buildConversation,
  groupFoldable,
  messageSegments,
  type ChatMessage,
  type TextSegment,
} from '../lib/parse'

// 默认折叠的长文本块，点击 summary 展开。
function FoldedText(props: { label: string; text: string }) {
  const { t } = useTranslation()
  return (
    <details className='rounded border border-current/20 px-2 py-1'>
      <summary className='cursor-pointer text-xs opacity-70 select-none'>
        {props.label} · {t('{{count}} chars', { count: props.text.length })}
      </summary>
      <div className='mt-1 break-words whitespace-pre-wrap opacity-80'>
        {props.text}
      </div>
    </details>
  )
}

// 连续多个折叠块再套一层折叠，展开后才是各个折叠块。
function FoldedGroup(props: { count: number; children: ReactNode }) {
  const { t } = useTranslation()
  return (
    <details className='rounded border border-current/20 px-2 py-1'>
      <summary className='cursor-pointer text-xs opacity-70 select-none'>
        {t('{{count}} folded items', { count: props.count })}
      </summary>
      <div className='mt-1 space-y-1'>{props.children}</div>
    </details>
  )
}

// system、旁路请求（side）、客户端自动请求（auto）整条折叠
const isWholeFolded = (message: ChatMessage) =>
  ['system', 'side', 'auto'].includes(message.role)

// 可与相邻项合并折叠的消息：整条折叠的消息，或内容全是折叠块（如只有工具调用/工具结果）。
const isFoldedMessage = (message: ChatMessage) =>
  isWholeFolded(message) ||
  messageSegments(message).every((segment) => segment.folded)

// 折叠片段默认收起；assistant 等回复按 Markdown 渲染，用户输入保持原文。
function Segment(props: { segment: TextSegment; isUser: boolean }) {
  const { segment } = props
  if (segment.folded) {
    return <FoldedText label={segment.label ?? ''} text={segment.text} />
  }
  if (props.isUser) {
    return <div className='break-words whitespace-pre-wrap'>{segment.text}</div>
  }
  return (
    <Markdown breaks className='break-words'>
      {segment.text}
    </Markdown>
  )
}

function MessageBubble(props: { message: ChatMessage }) {
  const isUser = props.message.role === 'user'
  const isSystem = isWholeFolded(props.message)
  return (
    <div className={cn('flex', isUser ? 'justify-end' : 'justify-start')}>
      <div
        className={cn(
          'max-w-[85%] min-w-0 rounded-lg px-3 py-2 text-sm',
          isUser ? 'bg-primary text-primary-foreground' : 'bg-muted',
          isSystem && 'w-full max-w-full'
        )}
      >
        {isSystem ? (
          <FoldedText label={props.message.role} text={props.message.text} />
        ) : (
          <>
            <div className='mb-1 text-xs opacity-70'>{props.message.role}</div>
            <div className='space-y-1'>
              {groupFoldable(
                messageSegments(props.message),
                (segment) => segment.folded
              ).map((item) =>
                Array.isArray(item) ? (
                  <FoldedGroup key={item[0].id} count={item.length}>
                    {item.map((segment) => (
                      <Segment
                        key={segment.id}
                        segment={segment}
                        isUser={isUser}
                      />
                    ))}
                  </FoldedGroup>
                ) : (
                  <Segment key={item.id} segment={item} isUser={isUser} />
                )
              )}
            </div>
          </>
        )}
      </div>
    </div>
  )
}

// 原始请求正文可能很大，展开某一轮时才加载。
function RoundBody(props: { id: number }) {
  const { t } = useTranslation()
  const [opened, setOpened] = useState(false)
  const query = useQuery({
    queryKey: ['conversation-log', props.id],
    queryFn: () => getConversationLog(props.id),
    enabled: opened,
  })
  const preClass =
    'bg-muted mt-1 max-h-80 overflow-auto rounded p-2 text-xs whitespace-pre-wrap'
  return (
    <details onToggle={(e) => e.currentTarget.open && setOpened(true)}>
      <summary className='cursor-pointer text-xs'>
        {t('Request')} / {t('Response')}
      </summary>
      {query.isPending && (
        <p className='text-muted-foreground text-xs'>{t('Loading...')}</p>
      )}
      {query.isError && (
        <p className='text-destructive text-xs'>
          {t('Failed to load conversations')}
        </p>
      )}
      {query.data && (
        <div className='space-y-2'>
          <pre className={preClass}>{query.data.request}</pre>
          <pre className={preClass}>{query.data.response}</pre>
        </div>
      )}
    </details>
  )
}

// 对话视图按页加载正文（每页最近 N 轮），可向前翻页。
const PAGE_ROUNDS = 30

export function ConversationDetailDialog(props: {
  conversation: Conversation
}) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const [tab, setTab] = useState('chat')
  const id = props.conversation.conversation_id
  const query = useInfiniteQuery({
    queryKey: ['conversation', id, 'recent'],
    queryFn: ({ pageParam }) =>
      getConversationRounds(id, PAGE_ROUNDS, pageParam),
    initialPageParam: undefined as number | undefined,
    getNextPageParam: (page) =>
      page.length < PAGE_ROUNDS ? undefined : page[0]?.id,
    enabled: open,
  })
  const listQuery = useQuery({
    queryKey: ['conversation', id, 'list'],
    queryFn: () => getConversationRounds(id),
    enabled: open && tab === 'rounds',
  })
  // pages 从新到旧，每页内按时间正序
  const messages = buildConversation(
    [...(query.data?.pages ?? [])].reverse().flat()
  )
  const total = props.conversation.rounds

  return (
    <Dialog
      open={open}
      onOpenChange={setOpen}
      title={`${props.conversation.username} · ${props.conversation.model_name}`}
      description={t('{{count}} rounds', { count: total })}
      contentClassName='sm:max-w-4xl'
      contentHeight='85vh'
      trigger={
        <Button variant='outline' size='sm'>
          {t('View')}
        </Button>
      }
    >
      <Tabs value={tab} onValueChange={setTab}>
        <TabsList>
          <TabsTrigger value='chat'>{t('Conversation')}</TabsTrigger>
          <TabsTrigger value='rounds'>{t('Raw rounds')}</TabsTrigger>
        </TabsList>
        <TabsContent value='chat' className='space-y-3 pt-2'>
          {query.isPending && (
            <p className='text-muted-foreground text-sm'>{t('Loading...')}</p>
          )}
          {query.isError && (
            <p className='text-destructive text-sm'>
              {t('Failed to load conversations')}
            </p>
          )}
          {query.hasNextPage && (
            <Button
              variant='outline'
              size='sm'
              disabled={query.isFetchingNextPage}
              onClick={() => query.fetchNextPage()}
            >
              {t('Load earlier')}
            </Button>
          )}
          {groupFoldable(messages, isFoldedMessage).map((item) =>
            Array.isArray(item) ? (
              <div
                key={item[0].id}
                className='bg-muted rounded-lg px-3 py-2 text-sm'
              >
                <FoldedGroup count={item.length}>
                  {item.map((message) => (
                    <MessageBubble key={message.id} message={message} />
                  ))}
                </FoldedGroup>
              </div>
            ) : (
              <MessageBubble key={item.id} message={item} />
            )
          )}
        </TabsContent>
        <TabsContent value='rounds' className='space-y-4 pt-2'>
          {listQuery.isPending && (
            <p className='text-muted-foreground text-sm'>{t('Loading...')}</p>
          )}
          {listQuery.isError && (
            <p className='text-destructive text-sm'>
              {t('Failed to load conversations')}
            </p>
          )}
          {listQuery.data?.map((round, index) => (
            <div key={round.id} className='space-y-2 rounded-md border p-3'>
              <div className='flex flex-wrap items-center gap-2 text-xs'>
                <Badge variant='secondary'>#{index + 1}</Badge>
                <span className='font-mono'>
                  {dayjs.unix(round.created_at).format('YYYY-MM-DD HH:mm:ss')}
                </span>
                <span>{round.model_name}</span>
                <span>{round.path}</span>
                <span>HTTP {round.status_code}</span>
                {round.is_stream && <Badge variant='outline'>stream</Badge>}
              </div>
              <RoundBody id={round.id} />
            </div>
          ))}
        </TabsContent>
      </Tabs>
    </Dialog>
  )
}
