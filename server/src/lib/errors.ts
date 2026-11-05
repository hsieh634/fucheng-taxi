export class AppError extends Error {
  constructor(public status: number, public code: string, message: string) {
    super(message);
  }
}
export const badRequest = (msg: string, code = 'bad_request') => new AppError(400, code, msg);
export const unauthorized = (msg = '請先登入') => new AppError(401, 'unauthorized', msg);
export const forbidden = (msg = '沒有權限') => new AppError(403, 'forbidden', msg);
export const notFound = (msg = '找不到資料') => new AppError(404, 'not_found', msg);
export const conflict = (msg: string, code = 'conflict') => new AppError(409, code, msg);
