import type { Error as ErrorResponse } from './canonicalThreadTypes'

export class ApiError extends Error {
  status: number
  body?: unknown
  code?: ErrorResponse['code']

  constructor(status: number, message: string, body?: unknown) {
    super(message)
    this.status = status
    this.body = body
    const payload = body as Partial<ErrorResponse> | null
    if (typeof payload?.code === 'string') this.code = payload.code
  }
}

export async function readAPIResponse<T>(res: Response): Promise<T> {
  if (!res.ok) {
    let message = `${res.status} ${res.statusText}`
    let parsedBody: unknown
    try {
      parsedBody = await res.json()
      const record = parsedBody as Partial<ErrorResponse> | null
      if (typeof record?.error === 'string' && record.error) {
        message = record.error
      }
    } catch {
      // non-JSON error body; keep the status text
    }
    throw new ApiError(res.status, message, parsedBody)
  }
  const body = await res.text()
  // 202 and 204 acknowledge a write; an empty 200 is still a broken contract.
  if (!body && (res.status === 202 || res.status === 204)) return undefined as T
  return JSON.parse(body) as T
}
