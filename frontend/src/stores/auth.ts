import { defineStore } from 'pinia'
import http from '../api/http'

export interface UserProfile {
  id: number
  username: string
  displayName: string
  role: string
  customerCode: string | null
}

export interface DemoAccount {
  username: string
  displayName: string
  role: string
  roleLabel: string
  customerCode: string | null
}

export const ROLE_LABELS: Record<string, string> = {
  ADMIN: '系统管理员',
  SUPERVISOR: '仓库主管',
  RECEIVER: '收货/上架员',
  PICKER: '拣货员',
  COUNTER: '盘点员',
  SALES_CS: '客服/订单',
  FINANCE: '财务',
  CUSTOMER: '下单客户'
}

export const useAuthStore = defineStore('auth', {
  state: () => ({
    token: localStorage.getItem('erp_token') || '',
    user: (() => {
      try {
        const raw = localStorage.getItem('erp_user')
        return raw ? (JSON.parse(raw) as UserProfile) : null
      } catch {
        return null
      }
    })(),
    demoRoleSwitcherEnabled: true,
    demoAccounts: [] as DemoAccount[]
  }),
  getters: {
    isLoggedIn: (state) => Boolean(state.token && state.user),
    roleLabel: (state) => (state.user ? ROLE_LABELS[state.user.role] || state.user.role : ''),
    isCustomer: (state) => state.user?.role === 'CUSTOMER'
  },
  actions: {
    async loadMeta() {
      const res: any = await http.get('/auth/meta')
      if (res.ok) {
        this.demoRoleSwitcherEnabled = res.data.demoRoleSwitcherEnabled
        this.demoAccounts = res.data.demoAccounts || []
      }
    },
    async login(username: string, password: string) {
      const res: any = await http.post('/auth/login', { username, password })
      this.setSession(res.data.token, res.data.user)
      return res.data.user as UserProfile
    },
    async switchRole(username: string) {
      const res: any = await http.post('/auth/switch-role', { username })
      this.setSession(res.data.token, res.data.user)
      return res.data.user as UserProfile
    },
    async refreshMe() {
      if (!this.token) return
      const res: any = await http.get('/auth/me')
      if (res.ok) {
        this.user = res.data.user
        this.demoRoleSwitcherEnabled = res.data.demoRoleSwitcherEnabled
        localStorage.setItem('erp_user', JSON.stringify(res.data.user))
      }
    },
    setSession(token: string, user: UserProfile) {
      this.token = token
      this.user = user
      localStorage.setItem('erp_token', token)
      localStorage.setItem('erp_user', JSON.stringify(user))
    },
    logout() {
      this.token = ''
      this.user = null
      localStorage.removeItem('erp_token')
      localStorage.removeItem('erp_user')
    },
    hasAnyRole(...roles: string[]) {
      if (!this.user) return false
      return roles.includes(this.user.role)
    }
  }
})
