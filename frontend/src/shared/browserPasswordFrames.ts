export const PASSWORD_CAPTURE_CHANNEL = 'jaz:browser-passwords:capture'
export const PASSWORD_USERNAME_CHANNEL = 'jaz:browser-passwords:username'
export const PASSWORD_FILL_CHANNEL = 'jaz:browser-passwords:fill'
export const PASSWORD_RESULT_CHANNEL = 'jaz:browser-passwords:result'

export function passwordOrigin(value: string): string {
  try {
    const url = new URL(value)
    if (url.protocol === 'https:') {
      return url.origin
    }
    if (url.protocol === 'http:' && (url.hostname === 'localhost' || url.hostname === '127.0.0.1' || url.hostname === '[::1]')) {
      return url.origin
    }
    return ''
  } catch {
    return ''
  }
}
