import '@testing-library/jest-dom'
import { configure } from '@testing-library/react'

configure({ asyncUtilTimeout: 5000 })   // a busy machine takes longer than the usual second
