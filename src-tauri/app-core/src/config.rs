//! Host classification helpers shared by the URL policy.
//!
//! Plaintext HTTP/WS is only allowed for loopback hosts without an explicit
//! opt-in; private/LAN addresses require the per-provider insecure flag, and
//! public addresses are never allowed over plaintext. These helpers classify a
//! host string (or an IP literal) without performing DNS resolution — the URL
//! policy is a static syntactic check.

use std::net::{IpAddr, Ipv4Addr, Ipv6Addr};

/// How a host is reachable.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum HostClass {
    /// `localhost`, `*.localhost`, `127.0.0.0/8`, `::1`.
    Loopback,
    /// RFC1918 private ranges, link-local, CGNAT and IPv6 ULA/link-local.
    Private,
    /// Everything else, including hostnames that do not resolve statically.
    Public,
}

/// Classify a host string (with or without IPv6 brackets).
///
/// Hostnames other than `localhost`/`*.localhost` are conservatively treated
/// as `Public`; DNS is never consulted here.
pub fn classify_host(host: &str) -> HostClass {
    let trimmed = host.trim();
    let unbracketed = trimmed
        .strip_prefix('[')
        .and_then(|rest| rest.strip_suffix(']'))
        .unwrap_or(trimmed);
    let normalized = unbracketed.trim_end_matches('.').to_ascii_lowercase();
    if normalized.is_empty() {
        return HostClass::Public;
    }
    if normalized == "localhost" || normalized.ends_with(".localhost") {
        return HostClass::Loopback;
    }
    match normalized.parse::<IpAddr>() {
        Ok(ip) => classify_ip(ip),
        Err(_) => HostClass::Public,
    }
}

/// Classify a parsed IP address.
pub fn classify_ip(ip: IpAddr) -> HostClass {
    match ip {
        IpAddr::V4(v4) => classify_v4(v4),
        IpAddr::V6(v6) => classify_v6(v6),
    }
}

fn classify_v4(ip: Ipv4Addr) -> HostClass {
    let octets = ip.octets();
    if octets[0] == 127 {
        return HostClass::Loopback;
    }
    if ip.is_private() || ip.is_link_local() || is_cgnat(ip) || is_unspecified_or_this_network(ip) {
        return HostClass::Private;
    }
    HostClass::Public
}

fn is_cgnat(ip: Ipv4Addr) -> bool {
    // 100.64.0.0/10 (RFC 6598 shared address space)
    let o = ip.octets();
    o[0] == 100 && (o[1] & 0xC0) == 64
}

fn is_unspecified_or_this_network(ip: Ipv4Addr) -> bool {
    // 0.0.0.0/8 ("this network") — 0.0.0.0 is used as a local bind address.
    ip.octets()[0] == 0
}

fn classify_v6(ip: Ipv6Addr) -> HostClass {
    if let Some(mapped) = ip.to_ipv4_mapped() {
        return classify_v4(mapped);
    }
    if ip.is_loopback() {
        return HostClass::Loopback;
    }
    let first = ip.segments()[0];
    if ip.is_unique_local() || ip.is_unicast_link_local() || first == 0 {
        // fc00::/7 unique local, fe80::/10 link local, :: unspecified.
        return HostClass::Private;
    }
    HostClass::Public
}

/// True when the host is loopback.
pub fn is_loopback_host(host: &str) -> bool {
    classify_host(host) == HostClass::Loopback
}

/// True when the host is private (non-loopback).
pub fn is_private_host(host: &str) -> bool {
    classify_host(host) == HostClass::Private
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn localhost_variants_are_loopback() {
        assert_eq!(classify_host("localhost"), HostClass::Loopback);
        assert_eq!(classify_host("LOCALHOST"), HostClass::Loopback);
        assert_eq!(classify_host("localhost."), HostClass::Loopback);
        assert_eq!(classify_host("api.localhost"), HostClass::Loopback);
        assert_eq!(classify_host("LOCALHOST:1234"), HostClass::Public);
    }

    #[test]
    fn loopback_ipv4_is_loopback() {
        assert_eq!(classify_host("127.0.0.1"), HostClass::Loopback);
        assert_eq!(classify_host("127.255.255.254"), HostClass::Loopback);
        assert_eq!(classify_host("127.1.2.3"), HostClass::Loopback);
    }

    #[test]
    fn ipv4_private_ranges() {
        for host in [
            "10.0.0.1",
            "10.255.255.255",
            "172.16.0.1",
            "172.31.255.255",
            "192.168.0.1",
            "192.168.255.255",
            "169.254.10.10",
            "100.64.0.1",
            "100.127.255.255",
            "0.0.0.0",
        ] {
            assert_eq!(classify_host(host), HostClass::Private, "{host}");
        }
    }

    #[test]
    fn ipv4_public_addresses() {
        for host in [
            "8.8.8.8",
            "1.1.1.1",
            "172.15.255.255",
            "172.32.0.1",
            "100.128.0.1",
            "192.0.2.10",
            "203.0.113.5",
        ] {
            assert_eq!(classify_host(host), HostClass::Public, "{host}");
        }
    }

    #[test]
    fn ipv6_loopback_private_public() {
        assert_eq!(classify_host("::1"), HostClass::Loopback);
        assert_eq!(classify_host("[::1]"), HostClass::Loopback);
        assert_eq!(classify_host("fc00::1"), HostClass::Private);
        assert_eq!(classify_host("fd12:3456::1"), HostClass::Private);
        assert_eq!(classify_host("fe80::1"), HostClass::Private);
        assert_eq!(classify_host("::"), HostClass::Private);
        assert_eq!(classify_host("2001:4860:4860::8888"), HostClass::Public);
    }

    #[test]
    fn ipv4_mapped_ipv6_uses_ipv4_classification() {
        assert_eq!(classify_host("::ffff:127.0.0.1"), HostClass::Loopback);
        assert_eq!(classify_host("::ffff:192.168.1.10"), HostClass::Private);
        assert_eq!(classify_host("::ffff:8.8.8.8"), HostClass::Public);
    }

    #[test]
    fn hostnames_are_conservatively_public() {
        assert_eq!(classify_host("api.example.com"), HostClass::Public);
        assert_eq!(classify_host("evil.localhost.evil.com"), HostClass::Public);
        assert_eq!(classify_host(""), HostClass::Public);
    }

    #[test]
    fn convenience_predicates() {
        assert!(is_loopback_host("127.0.0.1"));
        assert!(!is_loopback_host("10.0.0.1"));
        assert!(is_private_host("10.0.0.1"));
        assert!(!is_private_host("localhost"));
    }
}
