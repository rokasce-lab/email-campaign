import type { Metadata } from "next";
import "@fontsource-variable/inter";
import "./globals.css";
import { ConfirmProvider } from "@/components/dialog";

export const metadata: Metadata = {
  title: "Content Factory",
  description: "Campaign content workflow — brief to approved HTML",
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en">
      <body>
        <ConfirmProvider>{children}</ConfirmProvider>
      </body>
    </html>
  );
}
