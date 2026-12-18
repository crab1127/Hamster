#[test]
fn runner_is_send_sync() {
    fn assert_send_sync<T: Send + Sync>() {}
    assert_send_sync::<hdm_burn::Runner>();
}
