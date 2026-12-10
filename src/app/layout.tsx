import type { Metadata, Viewport } from "next";
import { headers } from "next/headers";
import Script from "next/script";
import { AntdRegistry } from "@ant-design/nextjs-registry";
import { AppProviders } from "@/components/layout/app-providers";
import { appStorageKey } from "@/lib/storage-keys";
import { absoluteSiteUrl, browserIconHref, getPublicSiteSettings, siteMetadataBase } from "@/lib/server/site-metadata";
import { buildWebsiteStructuredData, serializeStructuredData } from "@/lib/structured-data";
import { PublicSessionBootstrap } from "@/stores/use-public-session-store";
import "./globals.css";
import React from "react";

const themeBootstrapScript = `try{const value=JSON.parse(localStorage.getItem(${JSON.stringify(appStorageKey("theme_store"))})||"{}");const theme=value?.state?.theme==="dark"?"dark":"light";document.documentElement.classList.toggle("dark",theme==="dark");document.documentElement.style.colorScheme=theme}catch{}`;

export const viewport: Viewport = {
    width: "device-width",
    initialScale: 1,
    viewportFit: "cover",
    themeColor: [
        { media: "(prefers-color-scheme: light)", color: "#ffffff" },
        { media: "(prefers-color-scheme: dark)", color: "#0a0a0a" },
    ],
};

export async function generateMetadata(): Promise<Metadata> {
    const site = await getPublicSiteSettings();
    const base = siteMetadataBase();
    const logoUrl = absoluteSiteUrl(site.logoUrl || "/logo.svg", base);
    const title = site.seoTitle || site.title;
    return {
        metadataBase: base,
        title,
        description: site.seoDescription,
        alternates: { canonical: "/" },
        keywords: site.seoKeywords
            .split(/[,，]/)
            .map((keyword) => keyword.trim())
            .filter(Boolean),
        openGraph: {
            type: "website",
            title,
            description: site.seoDescription,
            siteName: site.title,
            images: logoUrl ? [{ url: logoUrl }] : undefined,
            locale: "zh_CN",
        },
        twitter: {
            card: "summary",
            title,
            description: site.seoDescription,
            images: logoUrl ? [logoUrl] : undefined,
        },
    };
}

export default async function RootLayout({
    children,
}: Readonly<{
    children: React.ReactNode;
}>) {
    const [site, requestHeaders] = await Promise.all([getPublicSiteSettings(), headers()]);
    const nonce = requestHeaders.get("x-nonce") || undefined;
    const base = siteMetadataBase();
    const iconHref = browserIconHref(site);
    const websiteUrl = absoluteSiteUrl("/", base);
    const siteBootstrap = { logoUrl: site.logoUrl || "/logo.svg", title: site.title };
    const websiteStructuredData = buildWebsiteStructuredData({
        name: site.title,
        description: site.seoDescription,
        url: websiteUrl,
        logoUrl: absoluteSiteUrl(site.logoUrl || "/logo.svg", base),
    });

    return (
        <html lang="zh-CN" suppressHydrationWarning className="font-sans">
            <head>
                <script id="site-bootstrap" type="application/json" nonce={nonce} dangerouslySetInnerHTML={{ __html: serializeStructuredData(siteBootstrap) }} />
                <link rel="icon" href={iconHref} />
                <link rel="icon" type="image/svg+xml" href="/icon.svg" />
                <link rel="icon" type="image/png" sizes="48x48" href="/icon-48.png" />
                <link rel="icon" type="image/png" sizes="192x192" href="/icon-192.png" />
                <link rel="shortcut icon" href={iconHref} />
                <link rel="apple-touch-icon" sizes="192x192" href="/icon-192.png" />
            </head>
            <body
                className="bg-background text-foreground antialiased"
                style={{
                    fontFamily: '"SF Pro Display","SF Pro Text","PingFang SC","Microsoft YaHei","Helvetica Neue",sans-serif',
                }}
            >
                <Script id="theme-bootstrap" nonce={nonce} strategy="beforeInteractive">{themeBootstrapScript}</Script>
                <script id="website-json-ld" nonce={nonce} suppressHydrationWarning type="application/ld+json" dangerouslySetInnerHTML={{ __html: serializeStructuredData(websiteStructuredData) }} />
                <AntdRegistry>
                    <PublicSessionBootstrap site={siteBootstrap}>
                        <AppProviders>{children}</AppProviders>
                    </PublicSessionBootstrap>
                </AntdRegistry>
            </body>
        </html>
    );
}
