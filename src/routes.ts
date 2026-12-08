export type AppView = 'home'|'shop'|'cart'|'checkout'|'account'|'admin'|'product'|'about'|'contact'|'downloads'|'payment-result'

const staticAppViews: Record<string, AppView> = {
  '/': 'home',
  '/contact': 'contact',
  '/about': 'about',
  '/downloads': 'downloads',
  '/account': 'account',
  '/shop': 'shop',
  '/catalog': 'shop',
}

export function staticAppViewForPath(path: string): AppView|null {
  return staticAppViews[path] ?? null
}
