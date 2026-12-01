pub fn frame(kind: u8, data: &[u8]) -> anyhow::Result<Vec<u8>> {
    anyhow::ensure!(data.len() <= 16 << 20, "Kero 终端帧超过大小限制");
    let mut bytes = Vec::with_capacity(5 + data.len());
    bytes.push(kind);
    bytes.extend_from_slice(&(data.len() as u32).to_be_bytes());
    bytes.extend_from_slice(data);
    Ok(bytes)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn terminal_input_has_the_v3_wire_header() {
        assert_eq!(
            frame(b'i', "中\r".as_bytes()).unwrap(),
            [105, 0, 0, 0, 4, 228, 184, 173, 13]
        );
        assert!(frame(b'i', &vec![0; (16 << 20) + 1]).is_err());
    }
}
