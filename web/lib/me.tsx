'use client';
import { createContext, useContext } from 'react';

export interface Me { id: string; role: 'ADMIN' | 'MANAGER' | 'DRIVER'; permissions: string[]; cover?: { userId: string; name: string; endDate: string }[] }
export const MeCtx = createContext<Me | null>(null);
export const useMe = () => useContext(MeCtx)!;
/** UI hint only. The API enforces every permission; hiding a button is not security. */
export const can = (me: Me, p: string) => me.role === 'ADMIN' || (me.role === 'MANAGER' && me.permissions.includes(p));
