package expo.modules.telecomcall

/**
 * Process-wide bridge between the platform [TelecomConnectionService] (an Android
 * Service the Telecom framework binds directly) and [TelecomCallModule] (the Expo
 * Module the JS side talks to).
 *
 * The two objects live in the same process but are instantiated by different
 * owners — the framework creates the Service, Expo creates the Module — so they
 * cannot reference each other directly. A single volatile listener reference is
 * enough: there is at most one call and one module per user (Spec 014, one
 * surface per call).
 *
 * Every callback is delivered on the main thread by the Telecom framework. The
 * module funnels the ones it cares about into `sendEvent`, which is safe to call
 * from any thread.
 *
 * Nothing here throws: an event that arrives while no module is bound (the
 * process was restarted with the Service still alive) is simply dropped, which
 * is the same safe outcome as a missed notification.
 */
object TelecomCallBus {
  interface Listener {
    fun onAnswered(callControlId: String?)
    fun onDeclined(callControlId: String?)
    fun onDisconnected(callControlId: String?)
  }

  @Volatile
  private var listener: Listener? = null

  fun register(listener: Listener) {
    this.listener = listener
  }

  fun unregister(listener: Listener) {
    if (this.listener === listener) {
      this.listener = null
    }
  }

  fun answered(callControlId: String?) {
    listener?.onAnswered(callControlId)
  }

  fun declined(callControlId: String?) {
    listener?.onDeclined(callControlId)
  }

  fun disconnected(callControlId: String?) {
    listener?.onDisconnected(callControlId)
  }
}
