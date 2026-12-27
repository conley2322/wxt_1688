// v1 版本路由入口
import { Router } from 'express'

const router = Router()

router.use('/auth', (await import('./auth/index.js')).default)           // /api/v1/auth/**
router.use('/admin', (await import('./admin/index.js')).default)         // /api/v1/admin/**
router.use('/sync', (await import('./sync/index.js')).default)           // /api/v1/sync/**
router.use('/suppliers', (await import('./suppliers/index.js')).default) // /api/v1/suppliers/**
router.use('/products', (await import('./products/index.js')).default)   // /api/v1/products/**
router.use('/geo', (await import('./geo/index.js')).default)             // /api/v1/geo/**
router.use('/gallery', (await import('./gallery/index.js')).default)     // /api/v1/gallery/**
router.use('/updates', (await import('./updates/index.js')).default)     // /api/v1/updates/**

export default router
