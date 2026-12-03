import type {Metadata} from 'next';
import './globals.css';

export const metadata: Metadata = {
  title: 'Intelligent Estimator | Procurement workspace',
  description: 'Process procurement documents, verify source evidence, and review bill of materials estimates.',
};

export default function RootLayout({children}: Readonly<{children: React.ReactNode}>) {
  return <html lang="en"><body>{children}</body></html>;
}
