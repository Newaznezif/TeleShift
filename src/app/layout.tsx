import type { Metadata } from "next";
import "./globals.css";
export const metadata: Metadata = { title: "TeleShift | Telegram Channel Automation", description: "Automatically relay new public-channel posts to your Telegram channel." };
export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) { return <html lang="en"><body>{children}</body></html>; }
