import { useQuery } from '@tanstack/react-query'
import type { ColumnDef } from '@tanstack/react-table'
import { useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { DataTablePage, useDataTable } from '@/components/data-table'
import { SectionPageLayout } from '@/components/layout'
import dayjs from '@/lib/dayjs'
import { requireServerSuccess } from '@/lib/server-error-message'

import { CompactDateTimeRangePicker } from '../usage-logs/components/compact-date-time-range-picker'
import {
  LogsFilterField,
  LogsFilterInput,
  LogsFilterToolbar,
} from '../usage-logs/components/logs-filter-toolbar'
import {
  getConversations,
  type Conversation,
  type ConversationFilters,
} from './api'
import { ConversationDetailDialog } from './components/conversation-detail-dialog'

const EMPTY: Conversation[] = []

function formatTime(ts: number): string {
  return dayjs.unix(ts).format('YYYY-MM-DD HH:mm:ss')
}

function useColumns(): ColumnDef<Conversation>[] {
  const { t } = useTranslation()
  return useMemo(
    () => [
      {
        accessorKey: 'last_at',
        header: t('Last active'),
        size: 170,
        cell: ({ row }) => (
          <span className='font-mono tabular-nums'>
            {formatTime(row.original.last_at)}
          </span>
        ),
        meta: { label: t('Last active'), mobileTitle: true },
      },
      {
        accessorKey: 'first_at',
        header: t('Started'),
        size: 170,
        cell: ({ row }) => (
          <span className='font-mono tabular-nums'>
            {formatTime(row.original.first_at)}
          </span>
        ),
        meta: { label: t('Started') },
      },
      {
        accessorKey: 'username',
        header: t('Username'),
        size: 120,
        meta: { label: t('Username') },
      },
      {
        accessorKey: 'model_name',
        header: t('Model'),
        size: 200,
        meta: { label: t('Model') },
      },
      {
        accessorKey: 'rounds',
        header: t('Rounds'),
        size: 80,
        meta: { label: t('Rounds') },
      },
      {
        id: 'details',
        header: t('Details'),
        size: 80,
        enableHiding: false,
        cell: ({ row }) => (
          <ConversationDetailDialog conversation={row.original} />
        ),
        meta: { label: t('Details') },
      },
    ],
    [t]
  )
}

export function Conversations() {
  const { t } = useTranslation()
  const [filters, setFilters] = useState<ConversationFilters>({
    p: 1,
    page_size: 20,
  })
  const query = useQuery({
    queryKey: ['conversations', filters],
    queryFn: async () => requireServerSuccess(await getConversations(filters)),
    retry: false,
  })
  const columns = useColumns()
  const { table } = useDataTable({
    columns,
    data: query.data?.items ?? EMPTY,
    getRowId: (entry) => entry.conversation_id,
    totalCount: query.data?.total ?? 0,
    pagination: { pageIndex: filters.p - 1, pageSize: filters.page_size },
    onPaginationChange: (updater) => {
      setFilters((previous) => {
        const current = {
          pageIndex: previous.p - 1,
          pageSize: previous.page_size,
        }
        const next = typeof updater === 'function' ? updater(current) : updater
        return {
          ...previous,
          p: next.pageSize === previous.page_size ? next.pageIndex + 1 : 1,
          page_size: next.pageSize,
        }
      })
    },
    enableRowSelection: false,
    enableSorting: false,
    manualFiltering: true,
    manualPagination: true,
  })
  const update = (patch: Partial<ConversationFilters>) =>
    setFilters((previous) => ({ ...previous, ...patch, p: 1 }))

  const dateFilter = (
    <LogsFilterField wide>
      <CompactDateTimeRangePicker
        start={
          filters.start_timestamp === undefined
            ? undefined
            : new Date(filters.start_timestamp * 1000)
        }
        end={
          filters.end_timestamp === undefined
            ? undefined
            : new Date(filters.end_timestamp * 1000)
        }
        onChange={({ start, end }) =>
          update({
            start_timestamp: start
              ? Math.floor(start.getTime() / 1000)
              : undefined,
            end_timestamp: end ? Math.floor(end.getTime() / 1000) : undefined,
          })
        }
      />
    </LogsFilterField>
  )
  const textFilters = (
    <>
      <LogsFilterField>
        <LogsFilterInput
          aria-label={t('Username')}
          placeholder={t('Username')}
          value={filters.username ?? ''}
          onChange={(event) =>
            update({ username: event.target.value || undefined })
          }
        />
      </LogsFilterField>
      <LogsFilterField>
        <LogsFilterInput
          aria-label={t('Model')}
          placeholder={t('Model')}
          value={filters.model_name ?? ''}
          onChange={(event) =>
            update({ model_name: event.target.value || undefined })
          }
        />
      </LogsFilterField>
    </>
  )
  const hasFilters = Boolean(
    filters.username ||
    filters.model_name ||
    filters.start_timestamp ||
    filters.end_timestamp
  )

  return (
    <SectionPageLayout fixedContent>
      <SectionPageLayout.Title>{t('Conversations')}</SectionPageLayout.Title>
      <SectionPageLayout.Content>
        <div className='flex h-full min-h-0 flex-col'>
          <DataTablePage
            table={table}
            columns={columns}
            isLoading={query.isPending}
            isFetching={query.isFetching}
            emptyTitle={
              query.isError
                ? t('Failed to load conversations')
                : t('No records')
            }
            paginationInFooter
            className='h-auto min-h-0 flex-1'
            applyHeaderSize
            toolbar={
              <LogsFilterToolbar
                table={table}
                primaryFilters={
                  <>
                    {dateFilter}
                    {textFilters}
                  </>
                }
                mobilePinnedFilters={dateFilter}
                mobileFilters={textFilters}
                hasActiveFilters={hasFilters}
                searchLoading={query.isFetching}
                onSearch={() => void query.refetch()}
                onReset={() =>
                  setFilters({ p: 1, page_size: filters.page_size })
                }
              />
            }
          />
        </div>
      </SectionPageLayout.Content>
    </SectionPageLayout>
  )
}
