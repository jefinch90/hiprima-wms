import {ActionCenterProvider} from "@/components/ActionCenterData";
import WmsNotificationCenter from "@/components/WmsNotificationCenter";
import type { Metadata } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import "./globals.css";
import "./dashboard-redesign.css";
import "./wms-visual-theme.css";

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

export const metadata: Metadata = {
  title: "Hi.PRIMA WMS",
  description: "Warehouse Management System PT Prima Berkah Mulia",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html
      lang="id"
      className={`${geistSans.variable} ${geistMono.variable} h-full antialiased`}
    >
      <body data-hp-theme="jakarta" className="min-h-full flex flex-col"><ActionCenterProvider>{children}</ActionCenterProvider>  <WmsNotificationCenter />
      </body>
    </html>
  );
}
