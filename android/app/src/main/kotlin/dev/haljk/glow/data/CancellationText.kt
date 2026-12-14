package dev.haljk.glow.data

/**
 * Does this service wording mean "the job was cancelled"?
 *
 * The two queues are separate deployments and their wording is their own. Both have been
 * seen to answer a cancelled job with a **failed** status whose `error` is plain English
 * ("Job was cancelled"), which is why the phone showed a red 没成功 carrying the service's
 * own sentence. A cancelled job is not a failure: nothing went wrong, and either the user
 * asked to stop it or the queue dropped it before the model started.
 *
 * Matching on the wording is a compromise, but it is the only signal the queue gives for
 * this case: `status` stays `failed` and the rest of the payload is identical to a real
 * failure. The alternative — showing it as a failure — is worse.
 */
object CancellationText {
    private val HINTS = listOf("cancel", "取消")

    fun isCanceled(text: String): Boolean {
        val value = text.trim()
        if (value.isEmpty()) return false
        val lower = value.lowercase()
        return HINTS.any { lower.contains(it) }
    }
}
