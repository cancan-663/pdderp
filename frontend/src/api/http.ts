import axios from 'axios'
import { ElMessage } from 'element-plus'

const http = axios.create({
  baseURL: '/api',
  timeout: 20000
})

http.interceptors.request.use((config) => {
  const token = localStorage.getItem('erp_token')
  if (token) {
    config.headers.Authorization = `Bearer ${token}`
  }
  if (!config.headers['x-terminal']) {
    config.headers['x-terminal'] = window.location.pathname.startsWith('/portal') ? 'PORTAL' : 'WEB'
  }
  return config
})

http.interceptors.response.use(
  (response) => response.data,
  (error) => {
    const status = error?.response?.status
    const msg = error?.response?.data?.message || error.message || '请求失败'
    if (status === 401) {
      localStorage.removeItem('erp_token')
      localStorage.removeItem('erp_user')
      if (!window.location.pathname.startsWith('/login')) {
        window.location.href = '/login'
      }
    } else if (!error?.config?.headers?.['x-silent-error']) {
      ElMessage.error(msg)
    }
    return Promise.reject(error)
  }
)

export default http
